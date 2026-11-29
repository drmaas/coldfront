// SPDX-License-Identifier: GPL-3.0-only

//! Host animation settings via the Settings portal (`enable-animations`).

use ashpd::desktop::settings::Settings;

const GNOME_INTERFACE: &str = "org.gnome.desktop.interface";
const ENABLE_ANIMATIONS: &str = "enable-animations";

/// Read whether GNOME-style animations are enabled. Portal errors return `None`.
pub async fn read_animations_enabled() -> Option<bool> {
    let proxy = Settings::new().await.ok()?;
    proxy
        .read::<bool>(GNOME_INTERFACE, ENABLE_ANIMATIONS)
        .await
        .ok()
}
