use std::path::Path;

// rust-embed needs folder to exist.
fn main() {
    // `sqlx::migrate!` embeds them, cargo does not see it.
    println!("cargo:rerun-if-changed=migrations");
    let index = Path::new("frontend/dist/index.html");
    println!("cargo:rerun-if-changed={}", index.display());
    if !index.exists() {
        std::fs::create_dir_all("frontend/dist").expect("create frontend/dist");
        std::fs::write(
            index,
            "<!doctype html><title>Eider</title><p>Frontend not built.</p>\n",
        )
        .expect("write placeholder index.html");
    }
}
