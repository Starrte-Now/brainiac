use reader_core::{CancelToken, Document, install_web_cmaps, install_web_standard_fonts};
use reader_export::{Format, Options, TextMode, export};
use wasm_bindgen::prelude::*;

/// The fourteen standard fonts and the CJK character maps, for a PDF that brings none of its own.
#[wasm_bindgen]
pub fn install(fonts: &[u8], cmaps: &[u8]) -> bool {
    install_web_standard_fonts(fonts) && install_web_cmaps(cmaps)
}

/// Each page's text as it is laid out: a row's words on one line, columns kept apart by spaces.
#[wasm_bindgen]
pub fn pages(bytes: Vec<u8>) -> Result<Vec<String>, JsError> {
    let error = |e: reader_core::Error| JsError::new(&e.to_string());
    let doc = Document::from_bytes(bytes, None).map_err(error)?;
    let options = Options { format: Format::Text, text_mode: TextMode::Layout, threads: 1, ..Default::default() };
    (0..doc.page_count())
        .map(|page| {
            let mut out = Vec::new();
            export(&doc, &[page], &options, None, &CancelToken::default(), &mut out).map_err(error)?;
            Ok(String::from_utf8_lossy(&out).into_owned())
        })
        .collect()
}
