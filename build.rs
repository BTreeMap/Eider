use std::path::Path;
use std::process::Command;

fn main() {
    for path in [
        "frontend/src",
        "frontend/index.html",
        "frontend/package.json",
    ] {
        println!("cargo:rerun-if-changed={path}");
    }
    println!("cargo:rerun-if-env-changed=EIDER_SKIP_FRONTEND_BUILD");

    let frontend = Path::new("frontend");
    let dist = frontend.join("dist");
    let skip = std::env::var_os("EIDER_SKIP_FRONTEND_BUILD").is_some();
    if !skip
        && frontend.join("package.json").exists()
        && let Err(e) = npm_build(frontend)
    {
        println!("cargo:warning=frontend build skipped: {e}");
    }
    if !dist.join("index.html").exists() {
        std::fs::create_dir_all(&dist).expect("create frontend/dist");
        std::fs::write(
            dist.join("index.html"),
            "<!doctype html><title>Eider</title><p>Frontend not built.</p>\n",
        )
        .expect("write placeholder index.html");
    }
}

fn npm_build(dir: &Path) -> Result<(), String> {
    if !dir.join("node_modules").exists() {
        npm(dir, &["ci"])?;
    }
    npm(dir, &["run", "build"])
}

fn npm(dir: &Path, args: &[&str]) -> Result<(), String> {
    let status = Command::new("npm")
        .args(args)
        .current_dir(dir)
        .status()
        .map_err(|e| format!("npm: {e}"))?;
    status
        .success()
        .then_some(())
        .ok_or_else(|| format!("npm {} exited with {status}", args.join(" ")))
}
