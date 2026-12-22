// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

const PRODUCT_NAME: &str = env!("APP_BRAND_NAME");

#[tokio::main]
async fn main() {
    // Hidden CLI mode: when invoked with `--tectonic-compile <work_dir> <main_file>`,
    // run tectonic in this subprocess and exit. This isolates tectonic's global C state
    // so that a failed compilation doesn't poison the font cache for subsequent runs.
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).is_some_and(|arg| arg == "--check-extension") {
        if !(args.len() == 3 || (args.len() == 4 && args[3] == "--json")) || args[2] == "--json" {
            eprintln!("Usage: catalex-desktop --check-extension <dir> [--json]");
            std::process::exit(2);
        }
        match catalex_desktop_lib::check_extension_cli(std::path::Path::new(&args[2]), args.len() == 4) {
            Ok(output) => println!("{output}"),
            Err(error) => {
                eprintln!("{error}");
                std::process::exit(1);
            }
        }
        return;
    }
    if args.len() >= 4 && args[1] == "--tectonic-compile" {
        let work_dir = std::path::Path::new(&args[2]);
        let main_file = &args[3];
        match catalex_desktop_lib::tectonic_compile_subprocess(work_dir, main_file) {
            Ok(()) => std::process::exit(0),
            Err(e) => {
                eprintln!("{}", e);
                std::process::exit(1);
            }
        }
    }

    if let Err(error) = catalex_desktop_lib::run().await {
        eprintln!("{PRODUCT_NAME} service failed: {error}");
        std::process::exit(1);
    }
}
