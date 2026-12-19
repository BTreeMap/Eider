use std::path::Path;

// rust-embed needs frontend/dist; `npm run build` in frontend/ fills it.
fn main() {
    // sqlx::migrate! embeds migrations at compile time.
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
