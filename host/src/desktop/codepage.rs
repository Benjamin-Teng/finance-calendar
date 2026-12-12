//! Big5（cp950）位元組 → 字串（dynamic-event-types-and-revenue design D5）。
//!
//! MOPS 的靜態營收頁是 Big5。用系統的 `MultiByteToWideChar` 轉換，不必為一個來源新增編碼套件。
//! 不帶 `MB_ERR_INVALID_CHARS`：對應不到的位元組由系統換成替代字元，一個壞字不會讓整頁失敗。

use windows::Win32::Globalization::{MultiByteToWideChar, MULTI_BYTE_TO_WIDE_CHAR_FLAGS};

const CP950: u32 = 950;

/// 以 cp950 解碼；對應不到的位元組換成替代字元。只有系統呼叫本身失敗才回 `Err`。
pub fn decode_cp950(bytes: &[u8]) -> windows::core::Result<String> {
    // 空輸入對這個 API 是參數錯誤，不是空結果。
    if bytes.is_empty() {
        return Ok(String::new());
    }
    // cp950 的一個字元佔 1–2 位元組、都對應到一個 UTF-16 單元，所以位元組數就是足夠的緩衝長度。
    let mut wide = vec![0u16; bytes.len()];
    // SAFETY: 兩個切片的指標與長度由 windows crate 一併傳入，API 只讀 `bytes`、只在 `wide` 的長度內寫入。
    let written = unsafe {
        MultiByteToWideChar(
            CP950,
            MULTI_BYTE_TO_WIDE_CHAR_FLAGS(0),
            bytes,
            Some(&mut wide),
        )
    };
    match usize::try_from(written) {
        Ok(n) if n > 0 => Ok(String::from_utf16_lossy(&wide[..n])),
        _ => Err(windows::core::Error::from_thread()),
    }
}

/// 測試用：字串 → cp950，供其他模組組出 Big5 頁面。
#[cfg(test)]
pub fn encode_cp950(text: &str) -> Vec<u8> {
    use windows::core::PCSTR;
    use windows::Win32::Globalization::WideCharToMultiByte;

    let wide: Vec<u16> = text.encode_utf16().collect();
    let mut out = vec![0u8; wide.len() * 2];
    // SAFETY: 兩個切片的指標與長度由 windows crate 一併傳入；預設字元傳空指標＝用系統預設。
    let written =
        unsafe { WideCharToMultiByte(CP950, 0, &wide, Some(&mut out), PCSTR::null(), None) };
    out.truncate(usize::try_from(written).expect("長度不為負"));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_cp950_and_replaces_bad_bytes() {
        // 「台積電」的 Big5 位元組，前後夾 ASCII。
        assert_eq!(
            decode_cp950(b"<td>\xA5\x78\xBF\x6E\xB9\x71</td>").unwrap(),
            "<td>台積電</td>"
        );
        assert_eq!(decode_cp950(b"").unwrap(), "");
        assert_eq!(decode_cp950(b"2330, -4.25").unwrap(), "2330, -4.25");

        // 0xFF 不是合法的前導位元組、結尾的 0xA5 缺後半：各自換掉，其餘文字不受影響。
        let got = decode_cp950(b"A\xFFB\xA5\x78C\xA5").unwrap();
        assert!(got.starts_with('A') && got.contains("B台C"), "{got:?}");
        assert_ne!(got, "AB台C", "壞位元組要留下替代字元，不是消失");
    }

    #[test]
    fn the_test_encoder_round_trips() {
        let text = "上市公司115年11月份 2330 台積電";
        assert_eq!(decode_cp950(&encode_cp950(text)).unwrap(), text);
    }
}
