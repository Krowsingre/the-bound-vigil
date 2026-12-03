//! Whole-book translations (tbv-core's translations.rs) and the reader's own
//! AI (tbv-core's ai.rs), set up in Attunement. Apple Translate's half is in
//! look_up.rs.

use tauri::State;
use tbv_core::ai::{AiProvider, AiSetup, AiShown, PROVIDERS};
use tbv_core::translations::TranslationState;

use crate::{with_reader, with_library, AppLibrary, CommandResult};

#[tauri::command]
pub fn ai_providers() -> Vec<AiProvider> {
    PROVIDERS.to_vec()
}

#[tauri::command]
pub async fn ai_setup(state: State<'_, AppLibrary>) -> CommandResult<Option<AiShown>> {
    with_library(state, |library| library.ai_setup()).await
}

#[tauri::command]
pub async fn save_ai_setup(state: State<'_, AppLibrary>, setup: AiSetup) -> CommandResult<AiShown> {
    with_library(state, move |library| library.save_ai_setup(setup)).await
}

#[tauri::command]
pub async fn forget_ai_setup(state: State<'_, AppLibrary>) -> CommandResult<()> {
    with_library(state, |library| library.forget_ai_setup()).await
}

/// The models a service offers, for a setup not yet kept (its key empty: the kept one).
/// Also how Attunement tests a key.
#[tauri::command]
pub async fn ai_models(state: State<'_, AppLibrary>, setup: AiSetup) -> CommandResult<Vec<String>> {
    let setup = with_library(state, move |library| library.ai_setup_draft(setup)).await?;
    tauri::async_runtime::spawn_blocking(move || tbv_core::ai::models(&tbv_core::ai::Http, &setup))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// Translates a batch of a book's text blocks with the AI set up here, keeping their order.
#[tauri::command]
pub async fn ai_translate(state: State<'_, AppLibrary>, texts: Vec<String>, from: String, into: String) -> CommandResult<Vec<String>> {
    let setup = with_library(state, |library| library.ai_setup_full())
        .await?
        .ok_or_else(|| "Set up your AI in Attunement first.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || tbv_core::ai::translate(&tbv_core::ai::Http, &setup, &from, &into, &texts))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn save_translation(
    state: State<'_, AppLibrary>,
    book_id: String,
    engine: String,
    lang: String,
    section: i64,
    blocks: Vec<String>,
    sections: i64,
    name: String,
) -> CommandResult<()> {
    with_library(state, move |library| library.save_translation(&book_id, &engine, &lang, section, &blocks, sections, &name)).await
}

#[tauri::command]
pub async fn translation_section(state: State<'_, AppLibrary>, book_id: String, engine: String, lang: String, section: i64) -> CommandResult<Option<Vec<String>>> {
    with_reader(state, move |library| library.translation_section(&book_id, &engine, &lang, section)).await
}

#[tauri::command]
pub async fn translated_sections(state: State<'_, AppLibrary>, book_id: String, engine: String, lang: String) -> CommandResult<Vec<i64>> {
    with_reader(state, move |library| library.translated_sections(&book_id, &engine, &lang)).await
}

#[tauri::command]
pub async fn book_translations(state: State<'_, AppLibrary>, book_id: String) -> CommandResult<Vec<TranslationState>> {
    with_reader(state, move |library| library.book_translations(&book_id)).await
}
