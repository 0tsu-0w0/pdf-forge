//! パスワードで保護された（暗号化された）Office 文書を、変換の前に見分ける。
//!
//! 変換ソフトに渡すと、Office は見えないところでパスワードの入力を待ち続け、LibreOffice は理由のわからない失敗になる。
//! そこでファイルの中身から先に見分けて、すぐにわかりやすいエラーを返す。
//!
//! - Word・Excel・PowerPoint 2007 以降（.docx など）：暗号化すると ZIP ではなく複合ファイル（OLE）になり、
//!   中に EncryptedPackage ストリームができる
//! - Word 97-2003（.doc）：WordDocument ストリームの先頭（FIB）の fEncrypted フラグ
//! - Excel 97-2003（.xls）：Workbook ストリームに FILEPASS レコードがある
//! - PowerPoint 97-2003（.ppt）：Current User ストリームの headerToken が暗号化の値、または EncryptedSummary ストリームがある
//! - OpenDocument（.odt・.ods・.odp）：META-INF/manifest.xml に encryption-data がある

const CFB_MAGIC: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
const END_OF_CHAIN: u32 = 0xFFFF_FFFE;
/// 読むストリームの大きさの上限（見分けるのに必要なのは先頭だけ）
const MAX_STREAM: usize = 64 * 1024 * 1024;

fn u16_at(b: &[u8], o: usize) -> Option<u16> {
    Some(u16::from_le_bytes(b.get(o..o + 2)?.try_into().ok()?))
}

fn u32_at(b: &[u8], o: usize) -> Option<u32> {
    Some(u32::from_le_bytes(b.get(o..o + 4)?.try_into().ok()?))
}

struct Entry {
    name: String,
    kind: u8,
    start: u32,
    size: u64,
}

/// 複合ファイル（Compound File Binary）の簡単な読み取り
struct Cfb<'a> {
    bytes: &'a [u8],
    sector: usize,
    mini_sector: usize,
    mini_cutoff: u64,
    fat: Vec<u32>,
    minifat: Vec<u32>,
    entries: Vec<Entry>,
}

impl<'a> Cfb<'a> {
    fn open(bytes: &'a [u8]) -> Option<Self> {
        if bytes.get(..8)? != CFB_MAGIC {
            return None;
        }
        let shift = u16_at(bytes, 0x1E)?;
        let mini_shift = u16_at(bytes, 0x20)?;
        if !(7..=16).contains(&shift) || mini_shift > shift {
            return None;
        }
        let sector = 1usize << shift;
        let mut cfb = Cfb {
            bytes,
            sector,
            mini_sector: 1usize << mini_shift,
            mini_cutoff: u64::from(u32_at(bytes, 0x38)?),
            fat: vec![],
            minifat: vec![],
            entries: vec![],
        };
        // FAT の場所：ヘッダーの 109 個と、続きの DIFAT のセクター
        let mut fat_sectors: Vec<u32> = (0..109)
            .filter_map(|i| u32_at(bytes, 0x4C + i * 4))
            .filter(|&s| s < END_OF_CHAIN - 1)
            .collect();
        let mut difat = u32_at(bytes, 0x44)?;
        let per = sector / 4 - 1;
        for _ in 0..u32_at(bytes, 0x48)?.min(10_000) {
            if difat >= END_OF_CHAIN - 1 {
                break;
            }
            let base = cfb.offset(difat)?;
            fat_sectors.extend(
                (0..per)
                    .filter_map(|i| u32_at(bytes, base + i * 4))
                    .filter(|&s| s < END_OF_CHAIN - 1),
            );
            difat = u32_at(bytes, base + per * 4)?;
        }
        for s in fat_sectors {
            let base = cfb.offset(s)?;
            cfb.fat
                .extend((0..sector / 4).filter_map(|i| u32_at(bytes, base + i * 4)));
        }
        let minifat = cfb.chain_bytes(u32_at(bytes, 0x3C)?, usize::MAX)?;
        cfb.minifat = (0..minifat.len() / 4)
            .filter_map(|i| u32_at(&minifat, i * 4))
            .collect();
        let dir = cfb.chain_bytes(u32_at(bytes, 0x30)?, usize::MAX)?;
        for e in dir.chunks_exact(128) {
            let len = usize::from(u16_at(e, 64)?).min(64);
            let units: Vec<u16> = (0..len.saturating_sub(2) / 2)
                .filter_map(|i| u16_at(e, i * 2))
                .collect();
            cfb.entries.push(Entry {
                name: String::from_utf16_lossy(&units),
                kind: e[66],
                start: u32_at(e, 116)?,
                size: u64::from(u32_at(e, 120)?) | (u64::from(u32_at(e, 124)?) << 32),
            });
        }
        Some(cfb)
    }

    fn offset(&self, sector: u32) -> Option<usize> {
        let o = (sector as usize).checked_add(1)?.checked_mul(self.sector)?;
        (o < self.bytes.len()).then_some(o)
    }

    /// FAT のつながりをたどってセクターを並べる（最大 limit バイト）
    fn chain_bytes(&self, start: u32, limit: usize) -> Option<Vec<u8>> {
        let mut out = vec![];
        let mut s = start;
        let mut steps = 0;
        while s < END_OF_CHAIN - 1 && out.len() < limit.min(MAX_STREAM) {
            let o = self.offset(s)?;
            out.extend_from_slice(self.bytes.get(o..(o + self.sector).min(self.bytes.len()))?);
            s = *self.fat.get(s as usize)?;
            steps += 1;
            if steps > self.fat.len() {
                return None; // つながりが輪になっている
            }
        }
        Some(out)
    }

    fn has(&self, name: &str) -> bool {
        self.entries
            .iter()
            .any(|e| e.kind == 2 && e.name.eq_ignore_ascii_case(name))
    }

    /// ストリームの先頭（最大 limit バイト）
    fn stream(&self, name: &str, limit: usize) -> Option<Vec<u8>> {
        let e = self
            .entries
            .iter()
            .find(|e| e.kind == 2 && e.name.eq_ignore_ascii_case(name))?;
        let want = (e.size.min(MAX_STREAM as u64) as usize).min(limit);
        if e.size < self.mini_cutoff {
            // 小さいストリームはルートのストリーム（ミニストリーム）の中にある
            let root = self.entries.first()?;
            let ministream = self.chain_bytes(root.start, usize::MAX)?;
            let mut out = vec![];
            let mut s = e.start;
            let mut steps = 0;
            while s < END_OF_CHAIN - 1 && out.len() < want {
                let o = (s as usize).checked_mul(self.mini_sector)?;
                out.extend_from_slice(ministream.get(o..o + self.mini_sector)?);
                s = *self.minifat.get(s as usize)?;
                steps += 1;
                if steps > self.minifat.len() {
                    return None;
                }
            }
            out.truncate(want);
            Some(out)
        } else {
            let mut out = self.chain_bytes(e.start, want)?;
            out.truncate(want);
            Some(out)
        }
    }
}

/// Word 97-2003：FIB の fEncrypted
fn word_encrypted(cfb: &Cfb) -> bool {
    let Some(fib) = cfb.stream("WordDocument", 64) else {
        return false;
    };
    u16_at(&fib, 0) == Some(0xA5EC) && u16_at(&fib, 0x0A).is_some_and(|f| f & 0x0100 != 0)
}

/// Excel 97-2003：BOF の後の FILEPASS レコード
fn excel_encrypted(cfb: &Cfb) -> bool {
    let Some(book) = cfb
        .stream("Workbook", 1 << 20)
        .or_else(|| cfb.stream("Book", 1 << 20))
    else {
        return false;
    };
    let mut o = 0;
    for _ in 0..2000 {
        let (Some(kind), Some(len)) = (u16_at(&book, o), u16_at(&book, o + 2)) else {
            break;
        };
        match kind {
            0x002F => return true, // FILEPASS
            0x000A => break,       // EOF（最初のシートの前の部分が終わった）
            _ => o += 4 + usize::from(len),
        }
    }
    false
}

/// PowerPoint 97-2003：Current User の headerToken、または EncryptedSummary
fn powerpoint_encrypted(cfb: &Cfb) -> bool {
    if cfb.has("EncryptedSummary") {
        return true;
    }
    cfb.stream("Current User", 32)
        .and_then(|cu| u32_at(&cu, 12))
        == Some(0xF3D1_C4DF)
}

/// ZIP の中の1つのファイルを取り出す（中央ディレクトリから探す。最大 limit バイト）
fn zip_entry(bytes: &[u8], name: &str, limit: usize) -> Option<Vec<u8>> {
    // 末尾のコメントは最大 64KB
    let from = bytes.len().saturating_sub(22 + 0xFFFF);
    let eocd = (from..=bytes.len().checked_sub(22)?)
        .rev()
        .find(|&i| bytes[i..i + 4] == *b"PK\x05\x06")?;
    let count = usize::from(u16_at(bytes, eocd + 10)?);
    let mut o = u32_at(bytes, eocd + 16)? as usize;
    for _ in 0..count {
        if bytes.get(o..o + 4)? != b"PK\x01\x02" {
            return None;
        }
        let method = u16_at(bytes, o + 10)?;
        let size = u32_at(bytes, o + 20)? as usize;
        let name_len = usize::from(u16_at(bytes, o + 28)?);
        let extra_len = usize::from(u16_at(bytes, o + 30)?);
        let comment_len = usize::from(u16_at(bytes, o + 32)?);
        let local = u32_at(bytes, o + 42)? as usize;
        if bytes.get(o + 46..o + 46 + name_len)? == name.as_bytes() {
            if bytes.get(local..local + 4)? != b"PK\x03\x04" {
                return None;
            }
            let start = local
                + 30
                + usize::from(u16_at(bytes, local + 26)?)
                + usize::from(u16_at(bytes, local + 28)?);
            let data = bytes.get(start..start.checked_add(size)?)?;
            return match method {
                0 => Some(data[..data.len().min(limit)].to_vec()),
                8 => miniz_oxide::inflate::decompress_to_vec_with_limit(data, limit).ok(),
                _ => None,
            };
        }
        o += 46 + name_len + extra_len + comment_len;
    }
    None
}

/// OpenDocument：META-INF/manifest.xml に encryption-data がある
fn odf_encrypted(bytes: &[u8]) -> bool {
    let has = |b: &[u8], needle: &[u8]| b.windows(needle.len()).any(|w| w == needle);
    match zip_entry(bytes, "META-INF/manifest.xml", 4 << 20) {
        Some(manifest) => has(&manifest, b"encryption-data"),
        // 読めない ZIP は、そのまま中を探す（圧縮されていないときだけ見つかる）
        None => has(bytes, b"manifest:encryption-data"),
    }
}

/// パスワードで保護された文書か
pub fn is_password_protected(bytes: &[u8], ext: &str) -> bool {
    let ext = ext.to_ascii_lowercase();
    if bytes.starts_with(b"PK") {
        // 拡張子が違っていても見分けられるよう、ZIP ならすべて見る（Office 2007 以降の形式は暗号化すると ZIP でなくなる）
        return odf_encrypted(bytes);
    }
    let Some(cfb) = Cfb::open(bytes) else {
        return false;
    };
    if cfb.has("EncryptedPackage") || cfb.has("EncryptionInfo") {
        return true;
    }
    match ext.as_str() {
        "doc" | "dot" => word_encrypted(&cfb),
        "xls" | "xlsb" => excel_encrypted(&cfb),
        "ppt" | "pps" => powerpoint_encrypted(&cfb),
        // 拡張子と中身が違うこともあるので、すべて見る
        _ => word_encrypted(&cfb) || excel_encrypted(&cfb) || powerpoint_encrypted(&cfb),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn not_office_or_broken() {
        assert!(!is_password_protected(b"", "docx"));
        assert!(!is_password_protected(b"PK\x03\x04 plain zip", "docx"));
        let mut broken = CFB_MAGIC.to_vec();
        broken.extend_from_slice(&[0xFF; 600]);
        assert!(!is_password_protected(&broken, "doc"));
    }

    #[test]
    fn odf_manifest() {
        assert!(is_password_protected(
            b"PK\x03\x04...<manifest:encryption-data manifest:checksum-type=...",
            "odt"
        ));
        assert!(!is_password_protected(
            b"PK\x03\x04...<manifest:file-entry/>",
            "odt"
        ));
    }

    /// LibreOffice でパスワード（pw）を付けて保存したファイルと、付けずに保存したファイル
    #[test]
    fn real_files() {
        macro_rules! fixture {
            ($name:literal) => {
                (
                    $name,
                    include_bytes!(concat!(
                        env!("CARGO_MANIFEST_DIR"),
                        "/tests/fixtures/protect/",
                        $name
                    ))
                    .as_slice(),
                )
            };
        }
        let files = [
            fixture!("locked.doc"),
            fixture!("locked.docx"),
            fixture!("locked.xls"),
            fixture!("locked.xlsx"),
            fixture!("locked.pptx"),
            fixture!("plain.doc"),
            fixture!("plain.docx"),
            fixture!("plain.xls"),
            fixture!("plain.xlsx"),
            fixture!("plain.pptx"),
            fixture!("locked.odt"),
            fixture!("locked.ods"),
            fixture!("locked.odp"),
            fixture!("plain.odt"),
            fixture!("plain.ods"),
            fixture!("plain.odp"),
        ];
        for (name, bytes) in files {
            let ext = name.rsplit('.').next().unwrap();
            assert_eq!(
                is_password_protected(bytes, ext),
                name.starts_with("locked"),
                "{name}"
            );
            // 拡張子が違っていても見分けられる
            assert_eq!(
                is_password_protected(bytes, "bin"),
                name.starts_with("locked"),
                "{name}（拡張子なし）"
            );
        }
    }

    /// PowerPoint 97-2003 の暗号化（headerToken）。LibreOffice では作れないので、作った複合ファイルで試す
    #[test]
    fn ppt_header_token() {
        let mut cu = vec![0u8; 32];
        cu[12..16].copy_from_slice(&0xF3D1_C4DFu32.to_le_bytes());
        let locked = build_cfb(&[("Current User", &cu), ("PowerPoint Document", &[0; 16])]);
        assert!(is_password_protected(&locked, "ppt"));
        cu[12..16].copy_from_slice(&0xE391_C05Fu32.to_le_bytes());
        let plain = build_cfb(&[("Current User", &cu), ("PowerPoint Document", &[0; 16])]);
        assert!(!is_password_protected(&plain, "ppt"));
    }

    /// 小さいストリームだけの複合ファイルを作る（すべてミニストリームに入る）
    fn build_cfb(streams: &[(&str, &[u8])]) -> Vec<u8> {
        const S: usize = 512;
        // ミニストリーム（64 バイト単位）とミニ FAT
        let mut mini = vec![];
        let mut minifat: Vec<u32> = vec![];
        let mut starts = vec![];
        for (_, data) in streams {
            starts.push(mini.len() as u32 / 64);
            let n = data.len().div_ceil(64).max(1);
            let first = minifat.len() as u32;
            for i in 0..n as u32 {
                minifat.push(if i + 1 == n as u32 {
                    END_OF_CHAIN
                } else {
                    first + i + 1
                });
            }
            let mut d = data.to_vec();
            d.resize(n * 64, 0);
            mini.extend(d);
        }
        mini.resize(mini.len().div_ceil(S).max(1) * S, 0);
        // セクター：0 = FAT、1 = ディレクトリ、2 = ミニ FAT、3.. = ミニストリーム
        let mini_sectors = mini.len() / S;
        let mut fat = vec![0xFFFF_FFFDu32, END_OF_CHAIN, END_OF_CHAIN];
        for i in 0..mini_sectors as u32 {
            fat.push(if i + 1 == mini_sectors as u32 {
                END_OF_CHAIN
            } else {
                4 + i
            });
        }
        fat.resize(S / 4, 0xFFFF_FFFF);
        let mut out = vec![0u8; S];
        out[..8].copy_from_slice(&CFB_MAGIC);
        out[0x1A..0x1C].copy_from_slice(&3u16.to_le_bytes());
        out[0x1C..0x1E].copy_from_slice(&0xFFFEu16.to_le_bytes());
        out[0x1E..0x20].copy_from_slice(&9u16.to_le_bytes());
        out[0x20..0x22].copy_from_slice(&6u16.to_le_bytes());
        out[0x2C..0x30].copy_from_slice(&1u32.to_le_bytes());
        out[0x30..0x34].copy_from_slice(&1u32.to_le_bytes());
        out[0x38..0x3C].copy_from_slice(&4096u32.to_le_bytes());
        out[0x3C..0x40].copy_from_slice(&2u32.to_le_bytes());
        out[0x40..0x44].copy_from_slice(&1u32.to_le_bytes());
        out[0x44..0x48].copy_from_slice(&END_OF_CHAIN.to_le_bytes());
        for i in 0..109 {
            let v = if i == 0 { 0 } else { 0xFFFF_FFFF };
            out[0x4C + i * 4..0x50 + i * 4].copy_from_slice(&u32::to_le_bytes(v));
        }
        out.extend(fat.iter().flat_map(|v| v.to_le_bytes()));
        let entry = |name: &str, kind: u8, start: u32, size: u32| {
            let mut e = vec![0u8; 128];
            let units: Vec<u16> = name.encode_utf16().chain([0]).collect();
            for (i, u) in units.iter().enumerate() {
                e[i * 2..i * 2 + 2].copy_from_slice(&u.to_le_bytes());
            }
            e[64..66].copy_from_slice(&((units.len() * 2) as u16).to_le_bytes());
            e[66] = kind;
            e[68..80].copy_from_slice(&[0xFF; 12]);
            e[116..120].copy_from_slice(&start.to_le_bytes());
            e[120..124].copy_from_slice(&size.to_le_bytes());
            e
        };
        let mut dir = entry("Root Entry", 5, 3, (mini_sectors * S) as u32);
        for ((name, data), start) in streams.iter().zip(starts) {
            dir.extend(entry(name, 2, start, data.len() as u32));
        }
        dir.resize(S, 0);
        out.extend(dir);
        let mut mf: Vec<u8> = minifat.iter().flat_map(|v| v.to_le_bytes()).collect();
        mf.resize(S, 0xFF);
        out.extend(mf);
        out.extend(mini);
        out
    }

    #[test]
    fn encrypted_package() {
        let bytes = build_cfb(&[
            ("EncryptionInfo", &[1; 40]),
            ("EncryptedPackage", &[2; 100]),
        ]);
        assert!(is_password_protected(&bytes, "docx"));
        let other = build_cfb(&[("Something", &[1; 40])]);
        assert!(!is_password_protected(&other, "docx"));
    }
}
