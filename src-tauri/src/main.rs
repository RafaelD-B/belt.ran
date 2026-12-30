// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // `beltran mcp`: servidor MCP (stdio) para agentes — sem janela.
    if std::env::args().nth(1).as_deref() == Some("mcp") {
        beltran_lib::agent::run_stdio();
        return;
    }
    beltran_lib::run()
}
