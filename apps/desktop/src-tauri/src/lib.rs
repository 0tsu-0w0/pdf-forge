mod office;
mod protect;

use tauri::ipc::{InvokeBody, Request, Response};

/// Office 文書（本文は生のバイト列、拡張子は x-file-ext ヘッダー）を PDF にして返す
#[tauri::command]
async fn convert_office_to_pdf(request: Request<'_>) -> Result<Response, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("ファイルの中身を受け取れませんでした".into());
    };
    let ext = request
        .headers()
        .get("x-file-ext")
        .and_then(|v| v.to_str().ok())
        .filter(|e| !e.is_empty() && e.len() <= 8 && e.chars().all(|c| c.is_ascii_alphanumeric()))
        .ok_or("ファイルの種類がわかりません")?
        .to_string();
    let bytes = bytes.clone();
    let pdf = tauri::async_runtime::spawn_blocking(move || {
        office::convert(&bytes, &format!("document.{ext}"))
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(Response::new(pdf))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .invoke_handler(tauri::generate_handler![convert_office_to_pdf])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
