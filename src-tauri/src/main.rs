#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod ai;
mod cloud;
#[cfg(target_os = "macos")]
mod camera;
mod desktop;
mod meeting;
mod notifications;
mod reminders;
mod updates;

fn main() {
    desktop::run();
}
