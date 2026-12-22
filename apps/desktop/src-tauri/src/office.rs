//! Office 文書（Word・Excel・PowerPoint など）→ PDF の変換（C-07）。
//!
//! PC に入っている変換ソフトを使う。順番：
//! 1. Microsoft Office（Windows のみ。PowerShell から COM で Word・Excel・PowerPoint を動かし、PDF として書き出す）
//! 2. LibreOffice（`soffice --headless --convert-to pdf`）
//!
//! 受け取ったファイルは一時フォルダーに書き、変換が終わったらフォルダーごと消す。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// 変換にかけてよい時間（大きな表計算などを考えて長め）
const TIMEOUT: Duration = Duration::from_secs(180);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Word,
    Excel,
    PowerPoint,
}

/// 拡張子から種類を決める。対応しないものは None
pub fn kind_of(name: &str) -> Option<Kind> {
    let ext = Path::new(name).extension()?.to_str()?.to_ascii_lowercase();
    match ext.as_str() {
        "doc" | "docx" | "docm" | "dot" | "dotx" | "rtf" | "odt" | "txt" => Some(Kind::Word),
        "xls" | "xlsx" | "xlsm" | "xlsb" | "csv" | "ods" => Some(Kind::Excel),
        "ppt" | "pptx" | "pptm" | "pps" | "ppsx" | "odp" => Some(Kind::PowerPoint),
        _ => None,
    }
}

/// 一時フォルダー（終わったら消す）
struct TempDir(PathBuf);

impl TempDir {
    fn new() -> std::io::Result<Self> {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir =
            std::env::temp_dir().join(format!("pdf-forge-office-{}-{}", std::process::id(), nanos));
        fs::create_dir_all(&dir)?;
        Ok(Self(dir))
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// 子プロセスを、時間を区切って待つ。時間切れなら止めてエラー
fn run(mut cmd: Command) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    let start = Instant::now();
    loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(status) if status.success() => return Ok(()),
            Some(status) => {
                let mut raw = vec![];
                if let Some(mut s) = child.stderr.take() {
                    use std::io::Read;
                    let _ = s.read_to_end(&mut raw);
                }
                let err = String::from_utf8_lossy(&raw);
                let err = err.trim();
                return Err(if err.is_empty() {
                    format!("終了コード {}", status.code().unwrap_or(-1))
                } else {
                    err.chars().take(400).collect()
                });
            }
            None if start.elapsed() > TIMEOUT => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("時間内に終わりませんでした".into());
            }
            None => std::thread::sleep(Duration::from_millis(100)),
        }
    }
}

/// PowerShell から Office（COM）で PDF にする。パスは環境変数で渡す（スクリプトに埋め込まない）
#[cfg(windows)]
const OFFICE_SCRIPT: &str = r#"
$ErrorActionPreference = 'Stop'
$in = $env:PDFFORGE_IN; $out = $env:PDFFORGE_OUT
# 止まったときにこのスクリプトが起動した Office だけを終わらせられるよう、新しくできたプロセスを書き残す
# （すでに開いている Office に繋がったときは何も書かない＝利用者の Office は終わらせない）
function New-OfficeApp($progId, $procName) {
  $before = @(Get-Process $procName -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
  $app = New-Object -ComObject $progId
  $new = @(Get-Process $procName -ErrorAction SilentlyContinue | Where-Object { $before -notcontains $_.Id } | ForEach-Object { $_.Id })
  Set-Content -LiteralPath $env:PDFFORGE_PIDS -Value ($new -join ' ')
  $script:started = $new.Count -gt 0
  return $app
}
# 開いていた Office に繋がったときは Quit しない（利用者が開いている文書まで閉じてしまうため）
function Close-OfficeApp($app) {
  if ($script:started) { $app.Quit() }
  [void][Runtime.InteropServices.Marshal]::ReleaseComObject($app)
}
switch ($env:PDFFORGE_KIND) {
  'word' {
    $app = New-OfficeApp 'Word.Application' 'WINWORD'
    try {
      $app.Visible = $false; $app.DisplayAlerts = 0
      # パスワード付きのときに入力を待たず失敗するよう、わざと違うパスワードを渡す
      $doc = $app.Documents.Open($in, $false, $true, $false, 'pdfforge-no-password')
      try { $doc.ExportAsFixedFormat($out, 17) } finally { $doc.Close(0) }
    } finally { Close-OfficeApp $app }
  }
  'excel' {
    $app = New-OfficeApp 'Excel.Application' 'EXCEL'
    try {
      $app.Visible = $false; $app.DisplayAlerts = $false
      $book = $app.Workbooks.Open($in, 0, $true, [Type]::Missing, 'pdfforge-no-password')
      try { $book.ExportAsFixedFormat(0, $out) } finally { $book.Close($false) }
    } finally { Close-OfficeApp $app }
  }
  'powerpoint' {
    $app = New-OfficeApp 'PowerPoint.Application' 'POWERPNT'
    try {
      # PowerPoint の Open にはパスワードの引数がないので、「ファイル名::パスワード::」の書き方でわざと違うパスワードを渡す
      # （パスワードのない文書では無視される）。開けなかったときは入れ直さず、LibreOffice に任せる
      try { $pres = $app.Presentations.Open("$($in)::pdfforge-no-password::", -1, 0, 0) }
      catch { if ("$_" -match 'password|パスワード') { throw 'password' } else { throw } }
      try { $pres.SaveAs($out, 32) } finally { $pres.Close() }
    } finally { Close-OfficeApp $app }
  }
}
"#;

#[cfg(windows)]
fn with_office(kind: Kind, input: &Path, output: &Path) -> Result<(), String> {
    let pids = output.with_extension("pids");
    let mut cmd = Command::new("powershell.exe");
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        OFFICE_SCRIPT,
    ])
    .env("PDFFORGE_IN", input)
    .env("PDFFORGE_OUT", output)
    .env("PDFFORGE_PIDS", &pids)
    .env(
        "PDFFORGE_KIND",
        match kind {
            Kind::Word => "word",
            Kind::Excel => "excel",
            Kind::PowerPoint => "powerpoint",
        },
    );
    if let Err(e) = run(cmd) {
        // 入力待ちなどで止まった Office を残さない
        kill_started_office(&pids);
        return Err(e);
    }
    if output.is_file() {
        Ok(())
    } else {
        Err("PDF ができませんでした".into())
    }
}

/// スクリプトが起動した Office（PDFFORGE_PIDS に書き残したもの）を終わらせる
#[cfg(windows)]
fn kill_started_office(pids: &Path) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let Ok(text) = fs::read_to_string(pids) else {
        return;
    };
    for pid in text.split_whitespace().filter(|p| p.parse::<u32>().is_ok()) {
        let _ = Command::new("taskkill")
            .args(["/PID", pid, "/T", "/F"])
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

/// LibreOffice の実行ファイルの候補
fn soffice_candidates() -> Vec<PathBuf> {
    let mut list: Vec<PathBuf> = vec![];
    #[cfg(windows)]
    {
        for var in ["ProgramFiles", "ProgramFiles(x86)", "ProgramW6432"] {
            if let Some(base) = std::env::var_os(var) {
                list.push(
                    PathBuf::from(base)
                        .join("LibreOffice")
                        .join("program")
                        .join("soffice.exe"),
                );
            }
        }
        list.push(PathBuf::from("soffice.exe"));
    }
    #[cfg(target_os = "macos")]
    list.push(PathBuf::from(
        "/Applications/LibreOffice.app/Contents/MacOS/soffice",
    ));
    #[cfg(not(windows))]
    {
        list.push(PathBuf::from("soffice"));
        list.push(PathBuf::from("libreoffice"));
    }
    list
}

fn with_libreoffice(input: &Path, outdir: &Path, profile: &Path) -> Result<PathBuf, String> {
    let mut last = String::from("LibreOffice が見つかりません");
    // 開いている LibreOffice と設定を取り合わないよう、使い捨ての設定フォルダーで動かす
    let profile_url = format!(
        "-env:UserInstallation=file:///{}",
        profile
            .to_string_lossy()
            .replace('\\', "/")
            .trim_start_matches('/')
    );
    for exe in soffice_candidates() {
        if exe.is_absolute() && !exe.is_file() {
            continue;
        }
        let mut cmd = Command::new(&exe);
        cmd.arg(&profile_url)
            .args([
                "--headless",
                "--norestore",
                "--nolockcheck",
                "--convert-to",
                "pdf",
                "--outdir",
            ])
            .arg(outdir)
            .arg(input);
        match run(cmd) {
            Ok(()) => {
                let out = outdir.join(input.with_extension("pdf").file_name().unwrap_or_default());
                return if out.is_file() {
                    Ok(out)
                } else {
                    Err("LibreOffice で PDF ができませんでした".into())
                };
            }
            Err(e) => last = e,
        }
    }
    Err(last)
}

pub const PROTECTED: &str = "パスワードで保護された文書は PDF に変換できません。Office でパスワードを外して保存してから、もう一度開いてください。";

/// Office 文書を PDF にする。name は元のファイル名（拡張子で種類を決める）
pub fn convert(bytes: &[u8], name: &str) -> Result<Vec<u8>, String> {
    let kind =
        kind_of(name).ok_or_else(|| format!("「{name}」は変換できない種類のファイルです"))?;
    let ext = Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("bin")
        .to_ascii_lowercase();
    // Office はパスワードの入力を待って止まり、LibreOffice は理由のわからない失敗になるので、先に見分ける
    if crate::protect::is_password_protected(bytes, &ext) {
        return Err(PROTECTED.into());
    }
    let tmp = TempDir::new().map_err(|e| e.to_string())?;
    // 元の名前は使わない（記号や長さで変換ソフトが失敗しないように）
    let input = tmp.0.join(format!("document.{ext}"));
    fs::write(&input, bytes).map_err(|e| e.to_string())?;
    let outdir = tmp.0.join("out");
    fs::create_dir_all(&outdir).map_err(|e| e.to_string())?;
    let mut errors: Vec<String> = vec![];

    #[cfg(windows)]
    {
        let out = outdir.join("office.pdf");
        match with_office(kind, &input, &out) {
            Ok(()) => return fs::read(&out).map_err(|e| e.to_string()),
            // 見分けられなかった保護も、Office が言ってきたらそこで止める
            Err(e) if e.contains("password") || e.contains("パスワード") => {
                return Err(PROTECTED.into())
            }
            Err(e) => errors.push(format!("Microsoft Office：{e}")),
        }
    }
    let _ = kind;

    match with_libreoffice(&input, &outdir, &tmp.0.join("profile")) {
        Ok(out) => return fs::read(&out).map_err(|e| e.to_string()),
        Err(e) => errors.push(format!("LibreOffice：{e}")),
    }
    Err(format!(
        "PDF に変換できませんでした。Microsoft Office か LibreOffice が必要です。\n{}",
        errors.join("\n")
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kinds() {
        assert_eq!(kind_of("報告書.DOCX"), Some(Kind::Word));
        assert_eq!(kind_of("a.xlsx"), Some(Kind::Excel));
        assert_eq!(kind_of("b.pptx"), Some(Kind::PowerPoint));
        assert_eq!(kind_of("c.pdf"), None);
        assert_eq!(kind_of("noext"), None);
    }

    /// LibreOffice が入っている環境だけで確かめる
    #[test]
    fn converts_with_libreoffice_when_available() {
        if Command::new("soffice")
            .arg("--version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_err()
        {
            eprintln!("LibreOffice がないので飛ばします");
            return;
        }
        let pdf = convert("こんにちは、PDF\n2行目".as_bytes(), "メモ.txt").expect("変換できる");
        assert!(pdf.starts_with(b"%PDF"));
    }

    /// Windows：Office・LibreOffice がなければ、両方を試したことがわかるエラーになる（あれば変換できる）
    #[cfg(windows)]
    #[test]
    fn tries_office_then_libreoffice_on_windows() {
        match convert("hello".as_bytes(), "memo.txt") {
            Ok(pdf) => assert!(pdf.starts_with(b"%PDF")),
            Err(e) => {
                eprintln!("{e}");
                assert!(e.contains("Microsoft Office：") && e.contains("LibreOffice："));
            }
        }
    }

    #[test]
    fn rejects_unknown_kind() {
        assert!(convert(b"x", "a.zip").unwrap_err().contains("変換できない"));
    }

    /// パスワード付きの文書は、変換ソフトを動かさずにすぐ断る
    #[test]
    fn rejects_password_protected_quickly() {
        let bytes = include_bytes!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/protect/locked.docx"
        ));
        let start = Instant::now();
        assert_eq!(convert(bytes, "秘密.docx").unwrap_err(), PROTECTED);
        assert!(start.elapsed() < Duration::from_millis(200));
    }
}
