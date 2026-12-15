use std::{env, fs, path::PathBuf, process::Command};
fn main() {
    println!("cargo:rerun-if-changed=ui/gitscope.ico");
    if env::var("TARGET").unwrap() != "x86_64-pc-windows-msvc" {
        return;
    }
    let base = PathBuf::from(env::var_os("ProgramFiles(x86)").unwrap_or_default())
        .join(r"Windows Kits\10\bin");
    let compiler = fs::read_dir(base)
        .into_iter()
        .flatten()
        .flatten()
        .map(|d| d.path().join(r"x64\rc.exe"))
        .filter(|p| p.exists())
        .max()
        .unwrap_or_else(|| "rc.exe".into());
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let rc = out.join("icon.rc");
    let res = out.join("icon.res");
    fs::write(&rc, "1 ICON \"ui/gitscope.ico\"\n").unwrap();
    if Command::new(compiler)
        .args(["/nologo", "/fo"])
        .arg(&res)
        .arg(rc)
        .status()
        .is_ok_and(|s| s.success())
    {
        println!("cargo:rustc-link-arg={}", res.display())
    } else {
        println!("cargo:warning=Windows resource compiler unavailable, skipping EXE icon")
    }
}
