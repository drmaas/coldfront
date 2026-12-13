// SPDX-License-Identifier: GPL-3.0-only

mod app;
mod config;
mod i18n;
mod mapload;
mod motion_settings;
mod pollen_cache;
mod radar_autoplay;
mod stage;
mod view;

fn main() -> cosmic::iced::Result {
    let requested_languages = i18n_embed::DesktopLanguageRequester::requested_languages();
    i18n::init(&requested_languages);
    cosmic::applet::run::<app::AppModel>(())
}
