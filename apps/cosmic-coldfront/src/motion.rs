// SPDX-License-Identifier: GPL-3.0-only

//! GNOME `enable-animations` maps to reduced motion when false (portal).

use ashpd::desktop::settings::Settings;

const GNOME_INTERFACE: &str = "org.gnome.desktop.interface";
const ENABLE_ANIMATIONS: &str = "enable-animations";

/// Read `org.gnome.desktop.interface` / `enable-animations`. Portal errors stay `None`.
pub async fn read_animations_enabled() -> Option<bool> {
    let settings = Settings::new().await.ok()?;
    settings
        .read::<bool>(GNOME_INTERFACE, ENABLE_ANIMATIONS)
        .await
        .ok()
}
