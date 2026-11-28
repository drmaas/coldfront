// SPDX-License-Identifier: GPL-3.0-only

/// Radar playback always starts paused; the user presses Play to loop.
#[must_use]
pub fn initial_radar_playing() -> bool {
    false
}

/// When system animations are disabled, pause and never auto-start playback.
#[must_use]
pub fn playing_after_motion_change(playing: bool, animations_enabled: Option<bool>) -> bool {
    if animations_enabled == Some(false) {
        return false;
    }
    playing
}

#[cfg(test)]
mod tests {
    use super::{initial_radar_playing, playing_after_motion_change};

    #[test]
    fn initial_playback_is_paused() {
        assert!(!initial_radar_playing());
    }

    #[test]
    fn disabled_animations_forces_pause() {
        assert!(!playing_after_motion_change(true, Some(false)));
        assert!(!playing_after_motion_change(false, Some(false)));
    }

    #[test]
    fn unknown_animations_keeps_user_choice() {
        assert!(playing_after_motion_change(true, None));
        assert!(!playing_after_motion_change(false, None));
    }

    #[test]
    fn enabled_animations_keeps_user_choice() {
        assert!(playing_after_motion_change(true, Some(true)));
        assert!(!playing_after_motion_change(false, Some(true)));
    }
}