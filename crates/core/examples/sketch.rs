//! Sizes and rules on shapes, asked from outside: a question per line in, its answer per line out, both JSON.
//! `npm run test-sizes` checks the page's side of it with this. Weld and the like can be asked too: `{"op", "items"}`.
use std::io::{stdin, stdout, BufRead, Write};

fn main() {
    #[derive(serde::Deserialize)]
    struct Join { op: pilight_core::shapes::BoolOp, items: Vec<Vec<pilight_core::model::Path>>, #[serde(default)] groups: Vec<usize> }
    for line in stdin().lock().lines() {
        let Ok(line) = line else { return };
        if let Ok(j) = serde_json::from_str::<Join>(&line) {
            println!("{}", serde_json::to_string(&pilight_core::shapes::combine(&j.items, &j.groups, j.op)).unwrap());
            stdout().flush().ok();
            continue;
        }
        let answer = match serde_json::from_str(&line) {
            Ok(ask) => serde_json::to_string(&pilight_core::sketch::sketch(ask)).unwrap(),
            Err(e) => format!("{{\"error\":{:?}}}", e.to_string()),
        };
        println!("{answer}");
        stdout().flush().ok();
    }
}
