//! Ren'Py: черновик через Google и правила, которые делают из него живой русский текст.
//!
//! - `engine` — задания перевода, словари и обработка строки
//! - `script` — сценарий: кто говорит, кому, настроение сцены
//! - `passport` — пол героев с процентом уверенности
//! - `address` — «ты» и «вы»
//! - `gender` — род говорящего и собеседника
//! - `terms` — термины и названия
//! - `learned` — правила из принятых правок
//! - `edits` — загрузка правок и паспорта игры
//! - `data/` — словари, `game/` — моды, которые кладутся в игру

pub mod address;
pub mod dict;
pub mod edits;
pub mod engine;
pub mod gender;
pub mod glossary;
pub mod learned;
pub mod mood;
pub mod passport;
pub mod people;
pub mod script;
pub mod terms;
pub mod voice;
