//! A plugin's requests to devices on the local network (a smart plug, an air filter): the permission `network.local`,
//! and only to devices the user has allowed (src/lib/plugins/host.ts asks). What's here keeps them there: a local address
//! that isn't one of the user's lasers, since many Wi-Fi lasers start with one request, and isn't this computer, where
//! PiLight itself and other programs listen. Nothing is looked up or sent for an address on the internet.
use std::io::Read;
use std::net::{IpAddr, SocketAddr, ToSocketAddrs, UdpSocket};
use std::time::Duration;
use tauri::Url;

/// The most a device may answer with, bytes.
const MAX: usize = 1 << 20;
/// Ports where lasers take plain commands, line by line: a request's text could be read as some.
const LASER_PORTS: [u16; 6] = [23, 2323, 6688, 6699, 28900, 50200];
/// Endings nobody can own on the internet, so looking up such a name tells no one anything.
const LOCAL_NAMES: [&str; 5] = [".local", ".lan", ".home", ".home.arpa", ".internal"];

#[derive(serde::Deserialize)]
pub struct Request {
    url: String,
    method: String,
    headers: Vec<(String, String)>,
    body: Option<String>,
    /// ms
    timeout: u64,
}
#[derive(serde::Serialize)]
pub struct Answer {
    status: u16,
    #[serde(rename = "type")]
    kind: String,
    text: String,
}

/// An address on a home or workshop network: not the internet, not this computer, not one that reaches many.
fn local(ip: IpAddr) -> bool {
    match ip {
        // 169.254.169.254 is where cloud computers keep their secrets
        IpAddr::V4(a) => (a.is_private() || a.is_link_local()) && a.octets() != [169, 254, 169, 254],
        IpAddr::V6(a) => match a.to_ipv4_mapped() {
            Some(v4) => local(v4.into()),
            None => a.segments()[0] & 0xfe00 == 0xfc00,
        },
    }
}
fn plain(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V6(a) => a.to_ipv4_mapped().map_or(ip, IpAddr::V4),
        _ => ip,
    }
}

/// The device a request is for: its name or address, and port. Only by how it's written: nothing is looked up.
fn device(url: &str) -> Result<(Url, String, u16), String> {
    let u = Url::parse(url).map_err(|_| "The address can't be read. It should be like http://192.168.1.50/on.".to_string())?;
    if !matches!(u.scheme(), "http" | "https") {
        return Err("The address must start with http:// or https://.".into());
    }
    if !u.username().is_empty() || u.password().is_some() {
        return Err("The address can't have a name and password in it: use an Authorization header.".into());
    }
    let host = u.host_str().unwrap_or("").trim_matches(['[', ']']).trim_end_matches('.').to_ascii_lowercase();
    let port = u.port_or_known_default().unwrap_or(80);
    let ok = match host.parse::<IpAddr>() {
        Ok(ip) => local(ip),
        Err(_) => host != "localhost" && !host.is_empty() && (!host.contains('.') || LOCAL_NAMES.iter().any(|e| host.ends_with(e) && host.len() > e.len())),
    };
    if !ok {
        return Err(format!("{host} isn't a device on the local network. Plugins can't reach the internet or this computer."));
    }
    if LASER_PORTS.contains(&port) {
        return Err(format!("Plugins can't use port {port}: lasers take commands there."));
    }
    Ok((u, host, port))
}
fn named(host: &str, port: u16) -> String {
    if host.contains(':') { format!("[{host}]:{port}") } else { format!("{host}:{port}") }
}

/// The name or address in a laser's address as PiLight keeps it: with a port or web address round it, or a USB port's name.
fn laser_host(s: &str) -> Option<String> {
    let s = s.trim();
    let s = s.split_once("://").map_or(s, |(_, r)| r);
    let s = s.split('/').next().unwrap_or("");
    if s.is_empty() {
        return None;
    }
    if let Ok(ip) = s.trim_matches(['[', ']']).parse::<IpAddr>() {
        return Some(ip.to_string());
    }
    Some(s.rsplit_once(':').map_or(s, |(h, _)| h).trim_matches(['[', ']']).trim_end_matches('.').to_ascii_lowercase()).filter(|h| !h.is_empty())
}
/// All the addresses the lasers' names have now.
fn lasers_at(names: &[String]) -> Vec<IpAddr> {
    names
        .iter()
        .flat_map(|h| match h.parse::<IpAddr>() {
            Ok(ip) => vec![plain(ip)],
            // a USB port's name isn't one to look up
            Err(_) if h != "usb" && !h.strip_prefix("com").is_some_and(|n| n.parse::<u16>().is_ok()) => (h.as_str(), 0).to_socket_addrs().map(|l| l.map(|a| plain(a.ip())).collect()).unwrap_or_default(),
            Err(_) => vec![],
        })
        .collect()
}

/// Whether an address is this computer's own: it would be reached from itself. Nothing is sent.
fn this_computer(a: SocketAddr) -> bool {
    let any: SocketAddr = if a.is_ipv4() { ([0, 0, 0, 0], 0).into() } else { ([0u16; 8], 0).into() };
    UdpSocket::bind(any).and_then(|s| s.connect(a).and_then(|_| s.local_addr())).is_ok_and(|me| me.ip() == a.ip())
}

/// Where a device is, if a plugin may reach it: every address its name has must be all right.
fn whereabouts(host: &str, port: u16, lasers: &[String]) -> Result<Vec<SocketAddr>, String> {
    let names: Vec<String> = lasers.iter().filter_map(|l| laser_host(l)).collect();
    const LASER: &str = "That's a laser's address. Plugins can't talk to lasers.";
    if names.iter().any(|n| n == host) {
        return Err(LASER.into());
    }
    let at: Vec<SocketAddr> = (host, port).to_socket_addrs().map_err(|_| format!("There's no device named {host} on the network."))?.collect();
    // a name can have an address that only works on this link as well: those are left out
    let at: Vec<SocketAddr> = at.into_iter().filter(|a| !matches!(a.ip(), IpAddr::V6(x) if x.segments()[0] & 0xffc0 == 0xfe80)).collect();
    if at.is_empty() {
        return Err(format!("There's no device named {host} on the network."));
    }
    let ips = lasers_at(&names);
    for a in &at {
        let ip = plain(a.ip());
        if ips.contains(&ip) {
            return Err(LASER.into());
        }
        if !local(ip) || this_computer(SocketAddr::new(ip, port)) {
            return Err(format!("{host} isn't a device on the local network. Plugins can't reach the internet or this computer."));
        }
    }
    Ok(at)
}

fn send(r: &Request, host: &str, port: u16, at: Vec<SocketAddr>) -> Result<Answer, String> {
    // it goes to the addresses that were checked, not to what the name says a moment later; and nowhere else from there
    let agent = ureq::AgentBuilder::new().redirects(0).try_proxy_from_env(false).timeout(Duration::from_millis(r.timeout.clamp(100, 30_000))).resolver(move |_: &str| Ok(at.clone())).build();
    let mut q = agent.request(&r.method, &r.url);
    for (k, v) in &r.headers {
        q = q.set(k, v);
    }
    let who = named(host, port);
    let res = match match &r.body { Some(b) => q.send_string(b), None => q.call() } {
        Ok(x) | Err(ureq::Error::Status(_, x)) => x,
        Err(ureq::Error::Transport(e)) => return Err(format!("{who} didn't answer: {e}")),
    };
    let (status, kind) = (res.status(), res.header("content-type").unwrap_or("").chars().take(200).collect());
    let mut b = Vec::new();
    res.into_reader().take(MAX as u64 + 1).read_to_end(&mut b).map_err(|e| format!("{who} stopped answering: {e}"))?;
    if b.len() > MAX {
        return Err(format!("{who} sent more than 1 MB."));
    }
    Ok(Answer { status, kind, text: String::from_utf8_lossy(&b).into_owned() })
}

/// The device an address is for ("192.168.1.50:80"), which the user is asked about; an error if no plugin may reach it.
#[tauri::command]
pub fn plugin_device(url: String) -> Result<String, String> {
    device(&url).map(|(_, h, p)| named(&h, p))
}

/// Do a plugin's request, if it's for one of the devices it's `allowed` and not for one of the user's `lasers`.
#[tauri::command]
pub async fn plugin_request(request: Request, allowed: Vec<String>, lasers: Vec<String>) -> Result<Answer, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (_, host, port) = device(&request.url)?;
        if !allowed.contains(&named(&host, port)) {
            return Err("The user hasn't allowed that device.".into());
        }
        let at = whereabouts(&host, port, &lasers)?;
        send(&request, &host, port, at)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn only_addresses_on_the_local_network() {
        for (url, want) in [
            ("http://192.168.1.50/on", "192.168.1.50:80"), ("http://10.0.0.7:8123/api", "10.0.0.7:8123"), ("https://172.16.4.4", "172.16.4.4:443"),
            ("http://Plug.local./x", "plug.local:80"), ("http://shelly", "shelly:80"), ("http://[fd00::5]:8080/", "[fd00::5]:8080"), ("http://ha.home.arpa/", "ha.home.arpa:80"),
        ] {
            assert_eq!(plugin_device(url.into()).as_deref(), Ok(want), "{url}");
        }
        for url in [
            "http://example.com/", "http://8.8.8.8/", "http://evil.com:80/192.168.1.5", "http://192.168.1.5@evil.com/", "http://a:b@192.168.1.5/", "http://192.168.1.5.evil.com/",
            // this computer, however it's written
            "http://127.0.0.1:47820/", "http://localhost/", "http://localhost./", "http://2130706433/", "http://0x7f.1/", "http://0/", "http://[::1]/", "http://[::ffff:127.0.0.1]/",
            // others
            "http://169.254.169.254/latest", "http://[::ffff:8.8.8.8]/", "http://224.0.0.1/", "http://255.255.255.255/", "http://100.64.0.1/", "http://172.32.0.1/", "http://.local/", "http://fritz.box/",
            "ftp://192.168.1.5/", "file:///etc/hosts", "192.168.1.5", "",
            // where lasers listen
            "http://192.168.1.5:23/", "http://192.168.1.5:28900/",
        ] {
            assert!(plugin_device(url.into()).is_err(), "{url}");
        }
    }

    #[test]
    fn never_a_laser_and_never_this_computer() {
        for l in ["192.168.1.20", "192.168.1.20:23", "http://192.168.1.20:8080/x", "[::ffff:192.168.1.20]:80"] {
            assert!(whereabouts("192.168.1.20", 80, &[l.into()]).unwrap_err().contains("laser"), "{l}");
        }
        assert!(whereabouts("mylaser.local", 80, &["MyLaser.local:8080".into()]).unwrap_err().contains("laser"));
        assert!(whereabouts("192.168.1.21", 80, &["192.168.1.20".into(), "/dev/cu.usbserial-1".into(), "COM3".into(), "".into()]).is_ok());
        // a name that turns out to be this computer
        assert!(whereabouts("localhost", 80, &[]).is_err());
        assert!(this_computer(([127, 0, 0, 1], 80).into()));
        // this computer's own address on the network, if it has one
        let me = UdpSocket::bind("0.0.0.0:0").and_then(|s| s.connect("192.0.2.1:9").and_then(|_| s.local_addr()));
        if let Ok(me) = me {
            assert!(whereabouts(&me.ip().to_string(), 80, &[]).is_err());
        }
    }

    #[test]
    fn a_device_must_be_allowed() {
        let r = |url: &str| Request { url: url.into(), method: "GET".into(), headers: vec![], body: None, timeout: 200 };
        let ask = |url: &str, allowed: &[&str]| tauri::async_runtime::block_on(plugin_request(r(url), allowed.iter().map(|s| s.to_string()).collect(), vec!["10.255.255.1".into()])).err().unwrap();
        assert!(ask("http://10.255.255.2/", &[]).contains("allowed"));
        assert!(ask("http://10.255.255.2:81/", &["10.255.255.2:80"]).contains("allowed"));
        // allowed before it became a laser
        assert!(ask("http://10.255.255.1/", &["10.255.255.1:80"]).contains("laser"));
        assert!(ask("http://example.com/", &["example.com:80"]).contains("local network"));
    }

    /// A device that answers one request with `reply`, and what it was sent.
    fn serve(reply: Vec<u8>) -> (SocketAddr, std::thread::JoinHandle<String>) {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let at = l.local_addr().unwrap();
        let h = std::thread::spawn(move || {
            let (mut s, _) = l.accept().unwrap();
            let (mut got, mut buf) = (Vec::new(), [0u8; 4096]);
            loop {
                let n = s.read(&mut buf).unwrap();
                got.extend_from_slice(&buf[..n]);
                let text = String::from_utf8_lossy(&got).into_owned();
                if n == 0 || text.split_once("\r\n\r\n").is_some_and(|(h, b)| !h.contains("Content-Length") || b.len() >= 8) {
                    let _ = s.write_all(&reply);
                    return text;
                }
            }
        });
        (at, h)
    }

    #[test]
    fn sends_and_answers() {
        let r = |method: &str, body: Option<&str>| Request { url: "http://plug.local/rpc?x=1".into(), method: method.into(), headers: vec![("Authorization".into(), "Bearer t".into())], body: body.map(Into::into), timeout: 3000 };
        let (at, got) = serve(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\n\r\n{\"on\":true}".to_vec());
        let a = send(&r("POST", Some("{\"id\":1}")), "plug.local", 80, vec![at]).unwrap();
        assert_eq!((a.status, a.kind.as_str(), a.text.as_str()), (200, "application/json", "{\"on\":true}"));
        let got = got.join().unwrap();
        assert!(got.starts_with("POST /rpc?x=1 HTTP/1.1\r\n") && got.contains("Authorization: Bearer t") && got.ends_with("{\"id\":1}"), "{got}");
        // an error is an answer too, and a device can't send the request on to somewhere else
        let (at, _) = serve(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n".to_vec());
        assert_eq!(send(&r("GET", None), "plug.local", 80, vec![at]).unwrap().status, 404);
        let (at, _) = serve(b"HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:1/\r\nContent-Length: 0\r\n\r\n".to_vec());
        assert_eq!(send(&r("GET", None), "plug.local", 80, vec![at]).unwrap().status, 302);
        // too much
        let mut big = b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n".to_vec();
        big.resize(MAX + 100, b'x');
        let (at, _) = serve(big);
        assert!(send(&r("GET", None), "plug.local", 80, vec![at]).err().unwrap().contains("1 MB"));
    }
}
