// SPDX-License-Identifier: GPL-3.0-only

use std::collections::HashSet;
use std::time::{Duration, Instant};

use cosmic::iced::keyboard::{self, Modifiers};
use cosmic::iced::mouse::Button as MouseButton;
use cosmic::iced::mouse::ScrollDelta;
use cosmic::iced::platform_specific::shell::wayland::commands::popup::{
    destroy_popup, set_size as set_popup_size,
};
use cosmic::iced::window::{self, Id};
use cosmic::iced::{Event, Limits, Point, Size, Subscription, Task, event};
use cosmic::prelude::*;
use cosmic::surface::action::{self, LiveSettings};
use cosmic::widget;
use cosmic::widget::segmented_button;

use coldfront_core::{
    Alert, EchoField, Forecast, GeocodeHit, GestureCamera, HttpClient, PLAYBACK_PENDING_STALL_MS,
    Place, RadarFrame, RadarLookback, RadarSpeed, Raster, ReliefCamera, SnapshotTransform,
    applet_radar_frames_lookback, applet_radar_interval_ms, build_echo_field, clamp_relief_pitch,
    current_display_condition, default_relief_camera, display_icon_for_condition,
    display_temperature, echo_grid, format_radar_clock, geocode_query_allowed, is_us_zip,
    is_zip_lookup, place_from_geocode_hit, render_relief_with_pin, sample_echoes,
    snapshot_transform, symbolic_icon, zoom_toward,
};

const GEOCODE_SEARCH_DEBOUNCE: Duration = Duration::from_millis(300);

/// How long the Settings key row shows the copied tick.
const COPY_NOTICE_DURATION: Duration = Duration::from_millis(1500);

use crate::config::{self, Config};
use crate::fl;
use crate::mapload::{
    self, BasemapKind, LoadedFrame, MAP_VIEW_HEIGHT, MAP_VIEW_WIDTH, TileCache, TileKey,
    WeatherBundle,
};
use crate::motion_settings;
use crate::pollen_cache;
use crate::radar_autoplay::{
    deferred_offset_in_radar_frames, initial_radar_playing, playing_after_motion_change,
    should_apply_deferred_shown_offset,
};
use crate::stage::{self, StagePlan};
use crate::view;

pub const APP_ID: &str = "io.github.drmaas.CosmicColdfront";

pub(crate) const POPUP_WIDTH: f32 = 480.0;
const POPUP_HEIGHT: f32 = 440.0;
const RADAR_EXPAND_FALLBACK_WIDTH: f32 = 960.0;
const RADAR_EXPAND_FALLBACK_HEIGHT: f32 = 820.0;
const RADAR_EXPAND_MARGIN: f32 = 64.0;
const WEATHER_REFRESH: Duration = Duration::from_secs(30 * 60);
/// Debounce before settle fill + prefetch after a gesture.
const MAP_SETTLE: Duration = Duration::from_millis(50);
/// Throttle live tile fetches while pan/zoom is active.
const LIVE_FETCH: Duration = Duration::from_millis(120);
/// Throttle Relief background paints while pan/zoom is active.
const RELIEF_PAINT: Duration = Duration::from_millis(66);
/// Poll host animation settings while the Radar popup is open on the Radar tab.
const SETTINGS_POLL: Duration = Duration::from_secs(2);
/// Relief orbit repaints from cache at most once per display frame.
const GESTURE_FRAME: Duration = Duration::from_millis(16);

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum PopupTab {
    #[default]
    Current,
    Radar,
    Hourly,
    Forecast,
    Alerts,
    Air,
    Settings,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum RadarMode {
    #[default]
    Flat,
    Relief,
}

/// Key field in Settings. Selects the draft a copy acts on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeySource {
    Maptiler,
    Atmospore,
    Airnow,
}

/// Last pollen request outcome. The forecast itself lives in `PollenState`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum PollenRequest {
    /// Nothing in flight, and no failure to report.
    #[default]
    Idle,
    Loading,
    Error,
    Quota,
    NoKey,
}

/// Rounded place plus the UTC day the request was made for.
#[derive(Debug, Clone, PartialEq)]
struct PollenKey {
    latitude: f64,
    longitude: f64,
    day: String,
}

/// One owner for the pollen forecast, request state, and stale-result token.
#[derive(Debug, Default)]
pub(crate) struct PollenState {
    pub(crate) forecast: Option<coldfront_core::PollenForecast>,
    pub(crate) request: PollenRequest,
    /// Bumped on every reset or new request. Old results are dropped.
    generation: u64,
    /// Slot of the forecast on screen.
    loaded: Option<PollenKey>,
    /// Slot of the request in flight, captured when it starts.
    pending: Option<PollenKey>,
    /// Set on the first load attempt, so a restart reads the day cache once.
    cache_checked: bool,
}

impl PollenState {
    /// Drop a request that a place, key, or weather change made stale.
    fn invalidate(&mut self) {
        self.generation = self.generation.wrapping_add(1);
        self.pending = None;
        if self.request == PollenRequest::Loading {
            self.request = PollenRequest::Idle;
        }
    }

    /// Clear the forecast and every request marker.
    fn reset(&mut self) {
        self.forecast = None;
        self.loaded = None;
        self.request = PollenRequest::Idle;
        self.generation = self.generation.wrapping_add(1);
        self.pending = None;
    }

    fn has_loaded(&self, key: &PollenKey) -> bool {
        self.loaded.as_ref() == Some(key)
    }

    /// Adopt the on-disk success for this slot without spending a call.
    fn adopt_cached(&mut self, key: PollenKey, forecast: coldfront_core::PollenForecast) {
        self.forecast = Some(forecast);
        self.request = PollenRequest::Idle;
        self.loaded = Some(key);
        self.generation = self.generation.wrapping_add(1);
        self.pending = None;
    }

    /// Start a request and return its generation token.
    fn begin(&mut self, key: PollenKey) -> u64 {
        self.pending = Some(key);
        self.request = PollenRequest::Loading;
        self.generation = self.generation.wrapping_add(1);
        self.generation
    }

    fn apply_ready(
        &mut self,
        task_generation: u64,
        forecast: coldfront_core::PollenForecast,
    ) -> bool {
        if task_generation != self.generation {
            return false;
        }
        self.forecast = Some(forecast);
        self.request = PollenRequest::Idle;
        self.loaded = self.pending.take();
        true
    }

    fn apply_failed(&mut self, task_generation: u64, quota: bool) -> bool {
        if task_generation != self.generation {
            return false;
        }
        self.request = if quota {
            PollenRequest::Quota
        } else {
            PollenRequest::Error
        };
        // A quota lasts until 00:00 UTC. Do not spend another call today.
        self.loaded = if quota { self.pending.take() } else { None };
        self.pending = None;
        true
    }
}

pub struct AppModel {
    pub(crate) core: cosmic::Core,
    pub(crate) popup: Option<Id>,
    pub(crate) config: Config,
    pub(crate) zip_draft: String,
    pub(crate) geocode_hits: Vec<GeocodeHit>,
    geocode_hits_query: String,
    pub(crate) geocode_loading: bool,
    pub(crate) geocode_error: Option<String>,
    geocode_generation: u64,
    pub(crate) key_draft: String,
    /// Key row that shows the copied tick until its timer ends.
    pub(crate) copied_key: Option<KeySource>,
    generation: u64,
    airnow_generation: u64,
    map_generation: u64,
    settle_token: u64,
    pub(crate) place: Option<Place>,
    pub(crate) forecast: Option<Forecast>,
    pub(crate) alerts: Vec<Alert>,
    /// Alert cards whose details are expanded in the Alerts view, by index.
    pub(crate) expanded_alerts: HashSet<usize>,
    pub(crate) air: Option<coldfront_core::AirQuality>,
    /// AirNow current observation, kept separate from the Open-Meteo model.
    pub(crate) air_now: Option<coldfront_core::AirNowCurrent>,
    pub(crate) air_unavailable: bool,
    pub(crate) pollen: PollenState,
    /// Session toggle for the species with no pollen under the Allergens list.
    pub(crate) show_quiet_species: bool,
    pub(crate) atmospore_key_draft: String,
    pub(crate) airnow_key_draft: String,
    pub(crate) weather_loading: bool,
    pub(crate) refresh_failed: bool,
    pub(crate) map_error: Option<String>,
    pub(crate) selected_forecast_day: Option<usize>,
    pub(crate) active_tab: PopupTab,
    pub(crate) tab_model: segmented_button::SingleSelectModel,
    pub(crate) unit_model: segmented_button::SingleSelectModel,
    // Radar
    tile_cache: TileCache,
    tile_cache_epoch: u64,
    tile_inflight: HashSet<TileKey>,
    last_live_fetch_at: Option<Instant>,
    backfill_offsets_after_ready: Option<Vec<u32>>,
    relief_orbit_paint_at: Option<Instant>,
    relief_paint_token: u64,
    last_relief_paint_at: Option<Instant>,
    relief_paint_inflight: bool,
    relief_paint_pending: bool,
    /// Flat stage has completed a load (or Relief has a bitmap).
    flat_ready: bool,
    pub(crate) map_handle: Option<cosmic::iced::widget::image::Handle>,
    pub(crate) map_loading: bool,
    pub(crate) radar_tiles: usize,
    pub(crate) shown_offset: u32,
    /// Playback frame to apply on the next settle when a gesture is in progress.
    deferred_shown_offset: Option<u32>,
    pub(crate) playing: bool,
    pub(crate) radar_speed: RadarSpeed,
    pub(crate) radar_lookback: RadarLookback,
    /// Frozen lookback list (instants match the tiles that were requested).
    radar_frames: Vec<RadarFrame>,
    pub(crate) zoom: f64,
    pub(crate) pan_x: f64,
    pub(crate) pan_y: f64,
    /// Camera of the last presented snapshot (for gesture blit).
    settled_zoom: f64,
    settled_pan_x: f64,
    settled_pan_y: f64,
    settled_width: u32,
    settled_height: u32,
    pixel_ratio: f64,
    gesturing: bool,
    animations_enabled: Option<bool>,
    settings_watch_active: bool,
    /// Show the on-map pan/zoom hint until the first map gesture.
    gesture_hint: bool,
    pending_offsets: Vec<u32>,
    frames_ready: Vec<u32>,
    lookback_batch_inflight: bool,
    /// Wall-clock start of the current Wait on a pending blocker.
    playback_wait_started: Option<Instant>,
    drag: Option<DragState>,
    pointer: Option<Point>,
    map_hovered: bool,
    ctrl_held: bool,
    shift_held: bool,
    radar_opened: bool,
    /// Appearance the basemap tiles were fetched for.
    map_dark: bool,
    pub(crate) radar_expanded: bool,
    expanded_size: Option<Size>,
    pub(crate) radar_mode: RadarMode,
    relief_camera: ReliefCamera,
    relief_ground: Option<Raster>,
    relief_field: Option<EchoField>,
    /// Normalized ZIP pin position across the cached Relief ground.
    relief_pin: (f32, f32),
    pub(crate) relief_empty: bool,
    startup_fetch_done: bool,
}

#[derive(Clone, Copy, Debug)]
enum DragState {
    Pan {
        start: Point,
        pan_x: f64,
        pan_y: f64,
    },
    Orbit {
        start: Point,
        yaw: f32,
        pitch: f32,
    },
}

#[derive(Clone, Debug)]
pub struct WeatherLoaded {
    generation: u64,
    bundle: WeatherBundle,
}

#[derive(Debug, Clone)]
pub enum Message {
    TogglePopup,
    PopupClosed(Id),
    Surface(cosmic::surface::Action<Message>),
    UpdateConfig(Config),
    StartupFetch,
    /// Dev-only: open Radar popup when `COLDFRONT_VERIFY` is set.
    VerifyOpenRadar,
    /// Dev-only: expand radar when `COLDFRONT_VERIFY_EXPAND` is set.
    VerifyExpandRadar,
    /// Dev-only: nudge pan for screenshot proof when `COLDFRONT_VERIFY_PAN` is set.
    VerifyNudgePan,
    /// Dev-only: scroll the popup body down when `COLDFRONT_VERIFY_SCROLL` is set.
    VerifyScrollPopup,
    RefreshWeather,
    ZipDraft(String),
    SaveZip,
    GeocodeSearch {
        generation: u64,
    },
    GeocodeReady {
        generation: u64,
        hits: Vec<GeocodeHit>,
    },
    GeocodeFailed {
        generation: u64,
        message: String,
    },
    PickGeocode(usize),
    KeyDraft(String),
    SaveKey,
    ClearMaptilerKey,
    CopyMaptilerKey,
    /// Clear the copied tick when its timer ends.
    CopyNoticeDone {
        source: KeySource,
    },
    ToggleOsm(bool),
    SelectTab(PopupTab),
    ToggleAlertDetails(usize),
    TabActivated(segmented_button::Entity),
    UnitActivated(segmented_button::Entity),
    TogglePlay,
    CycleRadarSpeed,
    CycleRadarLookback,
    /// Show or hide the species with no pollen under the Allergens list.
    ToggleQuietSpecies,
    FrameSlider(u32),
    AdvanceRadar,
    ZoomIn,
    ZoomOut,
    Recenter,
    ToggleRadarExpand,
    RadarExpandWith(Option<Size>),
    ToggleRadarMode,
    MapPress,
    MapRightPress,
    MapRelease,
    MapLeave,
    MapMove(Point),
    MapScroll(ScrollDelta),
    MapSettle(u64),
    PrefetchDone {
        generation: u64,
        cache_epoch: u64,
        cache: Box<TileCache>,
    },
    /// Live gesture fetch finished; absorb by cache epoch only.
    TilesFetched {
        cache_epoch: u64,
        keys: Vec<TileKey>,
        cache: Box<TileCache>,
    },
    ReliefPainted {
        token: u64,
        map_generation: u64,
        cache_epoch: u64,
        offset_minutes: u32,
        zoom: f64,
        pan_x: f64,
        pan_y: f64,
        width: u32,
        height: u32,
        pixels: Vec<u8>,
        ground: Raster,
        field: EchoField,
        pin: (f32, f32),
        radar_tiles: usize,
        empty: bool,
    },
    SettingsAnimations(Option<bool>),
    PollSettingsAnimations,
    ScaleFactor(f64),
    Modifiers(Modifiers),
    PlaceReady {
        generation: u64,
        place: Place,
    },
    PlaceFailed {
        generation: u64,
        message: String,
    },
    WeatherReady(Box<WeatherLoaded>),
    WeatherFailed {
        generation: u64,
        message: String,
    },
    AirReady {
        generation: u64,
        air: coldfront_core::AirQuality,
    },
    AirFailed {
        generation: u64,
    },
    AirNowReady {
        generation: u64,
        air: Option<coldfront_core::AirNowCurrent>,
    },
    AirNowFailed,
    PollenReady {
        pollen_generation: u64,
        forecast: coldfront_core::PollenForecast,
    },
    PollenFailed {
        pollen_generation: u64,
        quota: bool,
    },
    OpenAirNow,
    OpenAtmospore,
    AtmosporeKeyDraft(String),
    SaveAtmosporeKey,
    ClearAtmosporeKey,
    CopyAtmosporeKey,
    AirNowKeyDraft(String),
    SaveAirNowKey,
    ClearAirNowKey,
    CopyAirNowKey,
    MapReady {
        generation: u64,
        cache_epoch: u64,
        zoom: f64,
        pan_x: f64,
        pan_y: f64,
        frame: Box<LoadedFrame>,
        pending: Vec<u32>,
        cache: Box<TileCache>,
    },
    OlderFrame {
        generation: u64,
        cache_epoch: u64,
        zoom: f64,
        pan_x: f64,
        pan_y: f64,
        offset_minutes: u32,
        frame: Box<LoadedFrame>,
        cache: Box<TileCache>,
    },
    FrameSkipped {
        generation: u64,
        offset_minutes: u32,
    },
    MapFailed {
        generation: u64,
        message: String,
    },
    LookbackBatch {
        generation: u64,
        cache_epoch: u64,
        newly_ready: Vec<u32>,
        attempted: Vec<u32>,
        fetched: bool,
        cache: Box<TileCache>,
    },
    SelectForecastDay(usize),
}

impl cosmic::Application for AppModel {
    type Executor = cosmic::executor::Default;
    type Flags = ();
    type Message = Message;

    const APP_ID: &'static str = APP_ID;

    fn core(&self) -> &cosmic::Core {
        &self.core
    }

    fn core_mut(&mut self) -> &mut cosmic::Core {
        &mut self.core
    }

    fn init(
        core: cosmic::Core,
        _flags: Self::Flags,
    ) -> (Self, Task<cosmic::Action<Self::Message>>) {
        let config = config::load();
        let active_tab = PopupTab::Current;
        let app = Self {
            core,
            popup: None,
            zip_draft: location_draft(&config),
            geocode_hits: Vec::new(),
            geocode_hits_query: String::new(),
            geocode_loading: false,
            geocode_error: None,
            geocode_generation: 0,
            key_draft: config.maptiler_api_key.clone(),
            atmospore_key_draft: config.atmospore_api_key.clone(),
            airnow_key_draft: config.airnow_api_key.clone(),
            copied_key: None,
            tab_model: build_tab_model(active_tab),
            unit_model: build_unit_model(config.fahrenheit),
            config,
            generation: 0,
            airnow_generation: 0,
            map_generation: 0,
            settle_token: 0,
            place: None,
            forecast: None,
            alerts: Vec::new(),
            expanded_alerts: HashSet::new(),
            air: None,
            air_now: None,
            air_unavailable: false,
            pollen: PollenState::default(),
            show_quiet_species: false,
            weather_loading: false,
            refresh_failed: false,
            map_error: None,
            selected_forecast_day: None,
            active_tab,
            tile_cache: TileCache::default(),
            tile_cache_epoch: 0,
            tile_inflight: HashSet::new(),
            last_live_fetch_at: None,
            backfill_offsets_after_ready: None,
            relief_orbit_paint_at: None,
            relief_paint_token: 0,
            last_relief_paint_at: None,
            relief_paint_inflight: false,
            relief_paint_pending: false,
            flat_ready: false,
            map_handle: None,
            map_loading: false,
            radar_tiles: 0,
            shown_offset: 0,
            deferred_shown_offset: None,
            playing: initial_radar_playing(),
            radar_speed: RadarSpeed::X1,
            radar_lookback: RadarLookback::Hours1,
            radar_frames: applet_radar_frames_lookback(RadarLookback::Hours1),
            zoom: 7.0,
            pan_x: 0.0,
            pan_y: 0.0,
            settled_zoom: 7.0,
            settled_pan_x: 0.0,
            settled_pan_y: 0.0,
            settled_width: MAP_VIEW_WIDTH,
            settled_height: MAP_VIEW_HEIGHT,
            pixel_ratio: 1.0,
            gesturing: false,
            animations_enabled: None,
            settings_watch_active: false,
            gesture_hint: true,
            pending_offsets: Vec::new(),
            frames_ready: Vec::new(),
            lookback_batch_inflight: false,
            playback_wait_started: None,
            drag: None,
            pointer: None,
            map_hovered: false,
            ctrl_held: false,
            shift_held: false,
            radar_opened: false,
            map_dark: cosmic::theme::is_dark(),
            radar_expanded: false,
            expanded_size: None,
            radar_mode: RadarMode::Flat,
            relief_camera: default_relief_camera(MAP_VIEW_WIDTH, MAP_VIEW_HEIGHT),
            relief_ground: None,
            relief_field: None,
            relief_pin: (0.5, 0.5),
            relief_empty: false,
            startup_fetch_done: false,
        };
        (app, Task::none())
    }

    fn on_close_requested(&self, id: Id) -> Option<Message> {
        Some(Message::PopupClosed(id))
    }

    fn view(&self) -> Element<'_, Self::Message> {
        view::panel(self)
    }

    fn view_window(&self, id: Id) -> Element<'_, Self::Message> {
        if self.popup != Some(id) {
            return widget::text("").into();
        }
        view::popup(self)
    }

    fn subscription(&self) -> Subscription<Self::Message> {
        let mut subscriptions = vec![
            self.core()
                .watch_config::<Config>(Self::APP_ID)
                .map(|update| Message::UpdateConfig(update.config)),
            event::listen_with(|event, _status, _id| match event {
                Event::Keyboard(keyboard::Event::ModifiersChanged(modifiers)) => {
                    Some(Message::Modifiers(modifiers))
                }
                Event::Mouse(cosmic::iced::mouse::Event::ButtonPressed(MouseButton::Right)) => {
                    Some(Message::MapRightPress)
                }
                Event::Mouse(cosmic::iced::mouse::Event::ButtonReleased(MouseButton::Left))
                | Event::Mouse(cosmic::iced::mouse::Event::ButtonReleased(MouseButton::Right)) => {
                    Some(Message::MapRelease)
                }
                Event::Window(window::Event::Rescaled(scale)) => {
                    Some(Message::ScaleFactor(f64::from(scale)))
                }
                _ => None,
            }),
        ];
        if !self.startup_fetch_done {
            subscriptions.push(
                cosmic::iced::time::every(Duration::from_millis(50)).map(|_| Message::StartupFetch),
            );
        } else if self.config.has_weather_location() {
            subscriptions
                .push(cosmic::iced::time::every(WEATHER_REFRESH).map(|_| Message::RefreshWeather));
        }
        if self.popup.is_some() && self.settings_watch_active && self.active_tab == PopupTab::Radar
        {
            subscriptions.push(
                cosmic::iced::time::every(SETTINGS_POLL).map(|_| Message::PollSettingsAnimations),
            );
        }
        if self.popup.is_some()
            && self.active_tab == PopupTab::Radar
            && self.playing
            && self.frames_ready.len() > 1
        {
            let interval_ms = u64::from(applet_radar_interval_ms(self.radar_speed));
            subscriptions.push(
                cosmic::iced::time::every(Duration::from_millis(interval_ms))
                    .map(|_| Message::AdvanceRadar),
            );
        }
        Subscription::batch(subscriptions)
    }

    fn update(&mut self, message: Self::Message) -> Task<cosmic::Action<Self::Message>> {
        // Appearance is only readable from the active theme, and a switch shows
        // up on the next message. Refetch the tiles, then handle this event.
        let dark = cosmic::theme::is_dark();
        if dark != self.map_dark {
            self.map_dark = dark;
            if self.radar_opened {
                return Task::batch([
                    self.reload_map(true),
                    Task::done(cosmic::Action::App(message)),
                ]);
            }
        }
        match message {
            Message::TogglePopup => return self.toggle_popup(),
            Message::PopupClosed(id) => {
                if self.popup == Some(id) {
                    self.popup = None;
                    self.drag = None;
                    self.radar_expanded = false;
                    self.expanded_size = None;
                    apply_popup_dismissed(&mut self.playback_wait_started);
                }
            }
            Message::Surface(action) => return Task::done(cosmic::action::surface(action)),
            Message::UpdateConfig(config) => {
                let location_changed = location_changed(&self.config, &config);
                let key_changed = config.maptiler_api_key != self.config.maptiler_api_key;
                let osm_changed = config.allow_osm_basemap != self.config.allow_osm_basemap;
                let pollen_key_changed = config.atmospore_api_key != self.config.atmospore_api_key;
                let airnow_key_changed = config.airnow_api_key != self.config.airnow_api_key;
                self.config = config;
                self.zip_draft = location_draft(&self.config);
                self.key_draft.clone_from(&self.config.maptiler_api_key);
                self.atmospore_key_draft
                    .clone_from(&self.config.atmospore_api_key);
                self.airnow_key_draft
                    .clone_from(&self.config.airnow_api_key);
                self.unit_model = build_unit_model(self.config.fahrenheit);
                if location_changed {
                    return self.start_weather_load(true);
                }
                let mut tasks = Vec::new();
                if pollen_key_changed {
                    self.pollen.reset();
                    tasks.push(self.load_pollen_if_stale());
                }
                if airnow_key_changed {
                    tasks.push(self.start_air_now_load());
                }
                if (key_changed || osm_changed) && self.radar_opened {
                    tasks.push(self.reload_map(true));
                }
                return Task::batch(tasks);
            }
            Message::StartupFetch => {
                if self.startup_fetch_done {
                    return Task::none();
                }
                self.startup_fetch_done = true;
                let mut tasks = Vec::new();
                if self.config.has_weather_location() {
                    tasks.push(self.start_weather_load(false));
                }
                if std::env::var_os("COLDFRONT_VERIFY").is_some() {
                    tasks.push(cosmic::task::future(async {
                        tokio::time::sleep(Duration::from_millis(2000)).await;
                        Message::VerifyOpenRadar
                    }));
                }
                return Task::batch(tasks);
            }
            Message::VerifyOpenRadar => {
                let mut tasks = Vec::new();
                if self.popup.is_none() {
                    tasks.push(self.toggle_popup());
                }
                tasks.push(self.select_tab(verify_tab_from_env()));
                if std::env::var_os("COLDFRONT_VERIFY_EXPAND").is_some() {
                    tasks.push(cosmic::task::future(async {
                        tokio::time::sleep(Duration::from_millis(5000)).await;
                        Message::VerifyExpandRadar
                    }));
                }
                if std::env::var_os("COLDFRONT_VERIFY_PAN").is_some() {
                    tasks.push(cosmic::task::future(async {
                        tokio::time::sleep(Duration::from_millis(3500)).await;
                        Message::VerifyNudgePan
                    }));
                }
                if std::env::var_os("COLDFRONT_VERIFY_SCROLL").is_some() {
                    tasks.push(cosmic::task::future(async {
                        tokio::time::sleep(Duration::from_millis(6000)).await;
                        Message::VerifyScrollPopup
                    }));
                }
                return Task::batch(tasks);
            }
            Message::VerifyScrollPopup => {
                return cosmic::iced::widget::scrollable::scroll_to(
                    cosmic::iced::widget::Id::new("tab-body"),
                    cosmic::iced::widget::scrollable::AbsoluteOffset {
                        x: None,
                        y: Some(10_000.0),
                    },
                )
                .map(cosmic::Action::App);
            }
            Message::VerifyExpandRadar => {
                if self.radar_expanded {
                    return Task::none();
                }
                let Some(id) = self.core.main_window_id().or(self.popup) else {
                    return Task::none();
                };
                return window::monitor_size(id)
                    .map(|size| cosmic::Action::App(Message::RadarExpandWith(size)));
            }
            Message::VerifyNudgePan => {
                self.pan_x += 120.0;
                self.gesturing = true;
                return self.settle_now();
            }
            Message::RefreshWeather => {
                if self.config.has_weather_location() {
                    return self.start_weather_load(false);
                }
            }
            Message::OpenAirNow => {
                let _ = std::process::Command::new("xdg-open")
                    .arg(coldfront_core::AIRNOW_HOME)
                    .spawn();
            }
            Message::OpenAtmospore => {
                let _ = std::process::Command::new("xdg-open")
                    .arg(coldfront_core::ATMOSPORE_HOME)
                    .spawn();
            }
            Message::AtmosporeKeyDraft(value) => self.atmospore_key_draft = value,
            Message::SaveAtmosporeKey => return self.commit_atmospore_key(),
            Message::CopyAtmosporeKey => return self.copy_key(KeySource::Atmospore),
            Message::ClearAtmosporeKey => {
                clear_api_key_draft(&mut self.atmospore_key_draft);
                return self.commit_atmospore_key();
            }
            Message::AirNowKeyDraft(value) => self.airnow_key_draft = value,
            Message::SaveAirNowKey => return self.commit_airnow_key(),
            Message::CopyAirNowKey => return self.copy_key(KeySource::Airnow),
            Message::ClearAirNowKey => {
                clear_api_key_draft(&mut self.airnow_key_draft);
                return self.commit_airnow_key();
            }
            Message::ZipDraft(value) => {
                self.zip_draft = value;
                self.geocode_error = None;
                self.geocode_hits.clear();
                self.geocode_hits_query.clear();
                let trimmed = self.zip_draft.trim();
                if trimmed.is_empty() || is_zip_lookup(trimmed) {
                    self.geocode_loading = false;
                    return Task::none();
                }
                self.geocode_generation = self.geocode_generation.wrapping_add(1);
                let generation = self.geocode_generation;
                return cosmic::task::future(async move {
                    tokio::time::sleep(GEOCODE_SEARCH_DEBOUNCE).await;
                    Message::GeocodeSearch { generation }
                });
            }
            Message::GeocodeSearch { generation } => {
                if generation != self.geocode_generation {
                    return Task::none();
                }
                return self.run_geocode_search(generation);
            }
            Message::SaveZip => return self.save_location(),
            Message::GeocodeReady { generation, hits } => {
                if generation != self.geocode_generation {
                    return Task::none();
                }
                self.geocode_loading = false;
                self.geocode_hits = hits;
                self.geocode_hits_query = self.zip_draft.trim().to_string();
                if self.geocode_hits.is_empty() && !is_zip_lookup(&self.zip_draft) {
                    self.geocode_error = Some("no matching US cities found".into());
                }
            }
            Message::GeocodeFailed {
                generation,
                message,
            } => {
                if generation != self.geocode_generation {
                    return Task::none();
                }
                self.geocode_loading = false;
                self.geocode_hits.clear();
                self.geocode_hits_query.clear();
                self.geocode_error = Some(message);
            }
            Message::PickGeocode(index) => {
                let trimmed = self.zip_draft.trim();
                if self.geocode_hits_query != trimmed {
                    return Task::none();
                }
                let Some(hit) = self.geocode_hits.get(index).cloned() else {
                    return Task::none();
                };
                let place = place_from_geocode_hit(&hit);
                self.config.apply_place(&place);
                if is_us_zip(&place.zip) {
                    self.zip_draft.clone_from(&place.zip);
                } else {
                    self.zip_draft = format!("{}, {}", place.city, place.state_abbreviation);
                }
                self.geocode_hits.clear();
                self.geocode_hits_query.clear();
                self.geocode_error = None;
                config::save(&self.config);
                return self.start_weather_load(true);
            }
            Message::KeyDraft(value) => self.key_draft = value,
            Message::SaveKey => return self.commit_maptiler_key(),
            Message::CopyMaptilerKey => return self.copy_key(KeySource::Maptiler),
            Message::CopyNoticeDone { source } => {
                if self.copied_key == Some(source) {
                    self.copied_key = None;
                }
            }
            Message::ClearMaptilerKey => {
                clear_api_key_draft(&mut self.key_draft);
                return self.commit_maptiler_key();
            }
            Message::ToggleOsm(enabled) => {
                self.config.allow_osm_basemap = enabled;
                config::save(&self.config);
                if self.radar_opened {
                    return self.reload_map(true);
                }
            }
            Message::SelectTab(tab) => return self.select_tab(tab),
            Message::ToggleAlertDetails(index) => {
                if !self.expanded_alerts.remove(&index) {
                    self.expanded_alerts.insert(index);
                }
            }
            Message::TabActivated(entity) => {
                if let Some(&tab) = self.tab_model.data::<PopupTab>(entity) {
                    return self.select_tab(tab);
                }
            }
            Message::UnitActivated(entity) => {
                if let Some(&fahrenheit) = self.unit_model.data::<bool>(entity) {
                    self.config.fahrenheit = fahrenheit;
                    config::save(&self.config);
                    self.unit_model = build_unit_model(fahrenheit);
                }
            }
            Message::TogglePlay => apply_toggle_play(
                &mut self.playing,
                &mut self.deferred_shown_offset,
                &mut self.playback_wait_started,
            ),
            Message::CycleRadarSpeed => {
                self.radar_speed = self.radar_speed.next();
            }
            Message::CycleRadarLookback => {
                self.radar_lookback = self.radar_lookback.next();
                self.rebuild_radar_frames();
                return self.apply_lookback_change();
            }
            Message::ToggleQuietSpecies => {
                self.show_quiet_species = !self.show_quiet_species;
            }
            Message::FrameSlider(index) => {
                apply_frame_slider_scrub(
                    &mut self.playing,
                    &mut self.deferred_shown_offset,
                    &mut self.playback_wait_started,
                );
                if let Some(offset) = self.frame_offset_at(index as usize) {
                    self.shown_offset = offset;
                    if self.gesturing {
                        return self.schedule_settle();
                    }
                    return self.settle_now();
                }
            }
            Message::AdvanceRadar => return self.advance_radar(),
            Message::ZoomIn => return self.nudge_zoom(1.0),
            Message::ZoomOut => return self.nudge_zoom(-1.0),
            Message::Recenter => {
                self.pan_x = 0.0;
                self.pan_y = 0.0;
                let (view_width, view_height) = self.map_size();
                self.relief_camera = default_relief_camera(view_width, view_height);
                return self.paint_gesture();
            }
            Message::ToggleRadarMode => {
                self.radar_mode = match self.radar_mode {
                    RadarMode::Flat => RadarMode::Relief,
                    RadarMode::Relief => RadarMode::Flat,
                };
                if self.radar_mode == RadarMode::Relief {
                    let (view_width, view_height) = self.map_size();
                    self.relief_camera = default_relief_camera(view_width, view_height);
                }
                if self.gesturing {
                    return self.schedule_settle();
                }
                return self.settle_now();
            }
            Message::ToggleRadarExpand => {
                if self.radar_expanded {
                    return self.collapse_radar();
                }
                let Some(id) = self.core.main_window_id().or(self.popup) else {
                    return Task::none();
                };
                return window::monitor_size(id)
                    .map(|size| cosmic::Action::App(Message::RadarExpandWith(size)));
            }
            Message::RadarExpandWith(size) => return self.expand_radar(size),
            Message::MapPress => {
                if let Some(point) = self.pointer {
                    self.drag = Some(self.begin_drag(point, self.shift_held));
                }
            }
            Message::MapRightPress => {
                if self.active_tab != PopupTab::Radar
                    || self.radar_mode != RadarMode::Relief
                    || !self.map_hovered
                {
                    return Task::none();
                }
                if let Some(point) = self.pointer {
                    self.drag = Some(self.begin_drag(point, true));
                }
            }
            Message::MapRelease => {
                let was_pan = matches!(self.drag, Some(DragState::Pan { .. }));
                let was_orbit = matches!(self.drag, Some(DragState::Orbit { .. }));
                self.drag = None;
                if was_pan {
                    return self.schedule_settle();
                }
                if was_orbit {
                    self.present_current_snapshot();
                }
            }
            Message::MapLeave => {
                self.map_hovered = false;
                let was_pan = matches!(self.drag, Some(DragState::Pan { .. }));
                self.drag = None;
                if was_pan {
                    return self.schedule_settle();
                }
            }
            Message::MapMove(point) => {
                self.pointer = Some(point);
                self.map_hovered = true;
                match self.drag {
                    Some(DragState::Pan {
                        start,
                        pan_x,
                        pan_y,
                    }) => {
                        self.pan_x = pan_x + f64::from(point.x - start.x);
                        self.pan_y = pan_y + f64::from(point.y - start.y);
                        // Painted from cache at the live camera, coalesced to
                        // one frame so pointer motion stays ahead of compose.
                        return self.paint_gesture();
                    }
                    Some(DragState::Orbit { start, yaw, pitch }) => {
                        self.relief_camera.yaw = yaw + (point.x - start.x) * 0.005;
                        self.relief_camera.pitch =
                            clamp_relief_pitch(pitch + (point.y - start.y) * 0.004);
                        return self.paint_gesture();
                    }
                    None => {}
                }
            }
            Message::MapScroll(delta) => return self.handle_scroll(delta),
            Message::MapSettle(token) => {
                if token == self.settle_token {
                    self.gesturing = false;
                    self.apply_deferred_shown_offset();
                    return self.refresh_visible_map();
                }
            }
            Message::SettingsAnimations(enabled) => {
                let Some(enabled) = enabled else {
                    return Task::none();
                };
                if self.animations_enabled != Some(enabled) {
                    self.animations_enabled = Some(enabled);
                    apply_motion_settings_playback(
                        &mut self.playing,
                        &mut self.playback_wait_started,
                        enabled,
                    );
                }
            }
            Message::PollSettingsAnimations => {
                if self.popup.is_none() || self.active_tab != PopupTab::Radar {
                    return Task::none();
                }
                return cosmic::task::future(async move {
                    Message::SettingsAnimations(motion_settings::read_animations_enabled().await)
                });
            }
            Message::PrefetchDone {
                generation,
                cache_epoch,
                cache,
            } => {
                if prefetch_absorb_allowed(generation, self.map_generation)
                    && cache_absorb_allowed(cache_epoch, self.tile_cache_epoch)
                {
                    self.tile_cache.absorb(&cache);
                }
            }
            Message::TilesFetched {
                cache_epoch,
                keys,
                cache,
            } => {
                for key in &keys {
                    self.tile_inflight.remove(key);
                }
                if cache_absorb_allowed(cache_epoch, self.tile_cache_epoch) {
                    self.tile_cache.absorb(&cache);
                    if self.radar_mode == RadarMode::Flat {
                        let plan = self.stage_plan();
                        self.radar_tiles = plan.radar_tiles;
                        let covered = self.offset_playback_ready(self.shown_offset);
                        // Progressive live paint while gesturing; first settled picture waits for coverage.
                        if covered || self.gesturing {
                            self.flat_ready = true;
                            self.map_loading = false;
                        } else if self.flat_ready {
                            self.map_loading = false;
                        }
                        self.mark_offset_playback_ready(self.shown_offset);
                    } else if !self.gesturing {
                        let _ = self.recompose_current();
                    } else {
                        return self.schedule_relief_paint(false);
                    }
                }
            }
            Message::ReliefPainted {
                token,
                map_generation,
                cache_epoch,
                offset_minutes,
                zoom,
                pan_x,
                pan_y,
                width,
                height,
                pixels,
                ground,
                field,
                pin,
                radar_tiles,
                empty,
            } => {
                self.relief_paint_inflight = false;
                let pending = self.relief_paint_pending;
                self.relief_paint_pending = false;
                if token != self.relief_paint_token
                    || map_generation != self.map_generation
                    || !cache_absorb_allowed(cache_epoch, self.tile_cache_epoch)
                    || offset_minutes != self.shown_offset
                {
                    if pending {
                        return self.schedule_relief_paint(true);
                    }
                    return Task::none();
                }
                if !self.camera_matches(zoom, pan_x, pan_y) && self.gesturing {
                    // Stale camera while still gesturing: keep board transform path.
                    self.relief_ground.replace(ground);
                    self.relief_field.replace(field);
                    self.relief_pin = pin;
                    self.radar_tiles = radar_tiles;
                    self.relief_empty = empty;
                    self.present_snapshot(width, height, pixels, zoom, pan_x, pan_y);
                    self.flat_ready = true;
                    self.map_loading = false;
                    if pending {
                        return self.schedule_relief_paint(true);
                    }
                    return Task::none();
                }
                self.relief_ground.replace(ground);
                self.relief_field.replace(field);
                self.relief_pin = pin;
                self.radar_tiles = radar_tiles;
                self.relief_empty = empty;
                self.present_snapshot(width, height, pixels, zoom, pan_x, pan_y);
                self.flat_ready = true;
                self.map_loading = false;
                self.mark_offset_playback_ready(self.shown_offset);
                if pending {
                    return self.schedule_relief_paint(true);
                }
            }
            Message::ScaleFactor(scale) => {
                let next = scale.clamp(1.0, 2.0);
                if (next - self.pixel_ratio).abs() > 0.01 {
                    self.pixel_ratio = next;
                    if self.map_ready() && !self.gesturing {
                        return self.settle_now();
                    }
                }
            }
            Message::Modifiers(modifiers) => {
                self.ctrl_held = modifiers.control();
                self.shift_held = modifiers.shift();
            }
            Message::PlaceReady { generation, place } => {
                if generation != self.generation {
                    return Task::none();
                }
                self.place = Some(place.clone());
                let weather = spawn_weather_fetch(generation, place.clone());
                let air = spawn_air_quality_fetch(generation, place.latitude, place.longitude);
                let air_now = self.start_air_now_load();
                return Task::batch([weather, air, air_now]);
            }
            Message::PlaceFailed {
                generation,
                message,
            } => {
                if generation != self.generation {
                    return Task::none();
                }
                self.weather_loading = false;
                if self.forecast.is_some() {
                    self.refresh_failed = true;
                } else {
                    self.map_error = Some(message);
                }
                let _ = apply_air_failed(
                    generation,
                    self.generation,
                    &mut self.air,
                    &mut self.air_unavailable,
                );
            }
            Message::WeatherReady(loaded) => {
                if loaded.generation != self.generation {
                    return Task::none();
                }
                self.place = Some(loaded.bundle.place);
                self.forecast = Some(loaded.bundle.forecast);
                self.alerts = loaded.bundle.alerts;
                self.expanded_alerts.clear();
                self.weather_loading = false;
                self.refresh_failed = false;
                self.map_error = None;
                self.selected_forecast_day = None;
                let pollen = self.load_pollen_if_stale();
                if self.active_tab == PopupTab::Radar || self.radar_opened {
                    let clear_cache = !self.map_ready();
                    // Radar keys carry an offset, not the scan instant, so a
                    // same-place reload would keep old scans without this.
                    self.invalidate_radar_tiles();
                    return Task::batch([pollen, self.reload_map(clear_cache)]);
                }
                return pollen;
            }
            Message::WeatherFailed {
                generation,
                message,
            } => {
                if generation != self.generation {
                    return Task::none();
                }
                self.weather_loading = false;
                if self.forecast.is_some() {
                    self.refresh_failed = true;
                } else {
                    self.map_error = Some(message);
                }
            }
            Message::AirReady { generation, air } => {
                let _ = apply_air_ready(
                    generation,
                    self.generation,
                    &mut self.air,
                    &mut self.air_unavailable,
                    air,
                );
            }
            Message::AirFailed { generation } => {
                let _ = apply_air_failed(
                    generation,
                    self.generation,
                    &mut self.air,
                    &mut self.air_unavailable,
                );
            }
            Message::AirNowReady { generation, air } => {
                let _ =
                    apply_air_now_ready(generation, self.airnow_generation, &mut self.air_now, air);
            }
            // Keep the last AirNow reading on a same-place refresh failure;
            // a place change clears it before the new load starts.
            Message::AirNowFailed => {}
            Message::PollenReady {
                pollen_generation,
                forecast,
            } => {
                self.pollen.apply_ready(pollen_generation, forecast);
            }
            Message::PollenFailed {
                pollen_generation,
                quota,
            } => {
                self.pollen.apply_failed(pollen_generation, quota);
            }
            Message::MapReady {
                generation,
                cache_epoch,
                zoom,
                pan_x,
                pan_y,
                frame,
                pending,
                cache,
            } => {
                if cache_absorb_allowed(cache_epoch, self.tile_cache_epoch) {
                    self.tile_cache.absorb(&cache);
                }
                if generation != self.map_generation {
                    return Task::none();
                }
                self.map_loading = false;
                self.pending_offsets = pending;
                let presented = self.apply_frame(*frame, zoom, pan_x, pan_y);
                let next = self.load_next_frame();
                let backfill = self.backfill_offsets_after_ready.take();
                let mut tasks = vec![next];
                if let Some(offsets) = backfill.filter(|offsets| !offsets.is_empty()) {
                    tasks.push(self.spawn_backfill_offsets(offsets));
                }
                if self.radar_mode == RadarMode::Relief {
                    tasks.push(self.schedule_relief_paint(true));
                }
                if presented {
                    tasks.push(self.schedule_prefetch());
                    return Task::batch(tasks);
                }
                if !self.camera_matches(zoom, pan_x, pan_y) {
                    tasks.push(self.schedule_settle());
                    return Task::batch(tasks);
                }
                // Playback may have moved shown_offset while this fetch ran.
                if self.radar_mode == RadarMode::Flat {
                    let plan = self.stage_plan();
                    self.radar_tiles = plan.radar_tiles;
                    if self.offset_playback_ready(self.shown_offset) {
                        self.flat_ready = true;
                        self.map_loading = false;
                    }
                    tasks.push(self.schedule_prefetch());
                    return Task::batch(tasks);
                }
                if self.recompose_current() {
                    tasks.push(self.schedule_prefetch());
                    return Task::batch(tasks);
                }
                return Task::batch(tasks);
            }
            Message::OlderFrame {
                generation,
                cache_epoch,
                zoom,
                pan_x,
                pan_y,
                offset_minutes,
                frame,
                cache,
            } => {
                if cache_absorb_allowed(cache_epoch, self.tile_cache_epoch) {
                    self.tile_cache.absorb(&cache);
                }
                if generation != self.map_generation {
                    return Task::none();
                }
                self.finish_pending(offset_minutes);
                self.apply_frame(*frame, zoom, pan_x, pan_y);
                if self.radar_mode == RadarMode::Relief {
                    return Task::batch([self.schedule_relief_paint(true), self.load_next_frame()]);
                }
                return self.load_next_frame();
            }
            Message::FrameSkipped {
                generation,
                offset_minutes,
            } => {
                if generation == self.map_generation {
                    self.finish_pending(offset_minutes);
                    return self.load_next_frame();
                }
            }
            Message::MapFailed {
                generation,
                message,
            } => {
                if generation == self.map_generation {
                    self.map_loading = false;
                    // Keep a painted map after a soft edge-tile refresh fails.
                    if !self.map_ready() {
                        self.map_error = Some(message);
                    }
                }
            }
            Message::LookbackBatch {
                generation,
                cache_epoch,
                newly_ready,
                attempted: _attempted,
                fetched,
                cache,
            } => {
                let absorbed = cache_absorb_allowed(cache_epoch, self.tile_cache_epoch);
                if absorbed {
                    self.tile_cache.absorb(&cache);
                }
                if generation != self.map_generation {
                    return Task::none();
                }
                self.lookback_batch_inflight = false;
                if !fetched || !absorbed {
                    return Task::none();
                }
                let full: Vec<u32> = self
                    .radar_frames
                    .iter()
                    .map(|frame| frame.offset_minutes)
                    .collect();
                let ready: HashSet<u32> = self.frames_ready.iter().copied().collect();
                let pending: HashSet<u32> = self.pending_offsets.iter().copied().collect();
                let blocking_before =
                    wait_blocking_pending_offset(&full, &ready, &pending, self.shown_offset);
                // Only fully covered offsets leave pending; misses stay queued for retry.
                for offset in &newly_ready {
                    self.finish_pending(*offset);
                    if !self.frames_ready.contains(offset) {
                        self.frames_ready.push(*offset);
                    }
                }
                self.frames_ready.sort_unstable();
                if lookback_clears_playback_wait(blocking_before, &newly_ready) {
                    clear_playback_wait_clock(&mut self.playback_wait_started);
                }
                if !self.gesturing {
                    if self.radar_mode == RadarMode::Flat {
                        let plan = self.stage_plan();
                        self.radar_tiles = plan.radar_tiles;
                        if self.offset_playback_ready(self.shown_offset) || self.flat_ready {
                            self.flat_ready = true;
                            self.map_loading = false;
                        }
                    } else {
                        let _ = self.recompose_current();
                    }
                }
            }
            Message::SelectForecastDay(index) => {
                if self
                    .forecast
                    .as_ref()
                    .is_some_and(|forecast| index < forecast.daily.len())
                {
                    self.selected_forecast_day = if self.selected_forecast_day == Some(index) {
                        None
                    } else {
                        Some(index)
                    };
                }
            }
        }
        Task::none()
    }

    fn style(&self) -> Option<cosmic::iced::theme::Style> {
        Some(cosmic::applet::style())
    }
}

impl AppModel {
    fn commit_maptiler_key(&mut self) -> Task<cosmic::Action<Message>> {
        apply_maptiler_key_draft(&mut self.config, &self.key_draft);
        config::save(&self.config);
        if maptiler_key_change_needs_reload(self.radar_opened) {
            return self.reload_map(true);
        }
        Task::none()
    }

    fn commit_atmospore_key(&mut self) -> Task<cosmic::Action<Message>> {
        if apply_atmospore_key_draft(&mut self.config, &self.atmospore_key_draft)
            == ApiKeySave::Unchanged
        {
            return Task::none();
        }
        config::save(&self.config);
        self.pollen.reset();
        self.load_pollen_if_stale()
    }

    fn commit_airnow_key(&mut self) -> Task<cosmic::Action<Message>> {
        if apply_airnow_key_draft(&mut self.config, &self.airnow_key_draft) == ApiKeySave::Unchanged
        {
            return Task::none();
        }
        config::save(&self.config);
        self.start_air_now_load()
    }

    /// Copy one Settings key and show a tick on that row for a moment. The
    /// fields mask the key, so the user cannot select the text itself. An empty
    /// field copies nothing, so a click never replaces what the user already
    /// copied with an empty string.
    fn copy_key(&mut self, source: KeySource) -> Task<cosmic::Action<Message>> {
        let value = match source {
            KeySource::Maptiler => self.key_draft.as_str(),
            KeySource::Atmospore => self.atmospore_key_draft.as_str(),
            KeySource::Airnow => self.airnow_key_draft.as_str(),
        };
        if value.is_empty() {
            return Task::none();
        }
        self.copied_key = Some(source);
        Task::batch([
            cosmic::iced::clipboard::write(value.to_string()).map(cosmic::Action::App),
            cosmic::task::future(async move {
                tokio::time::sleep(COPY_NOTICE_DURATION).await;
                Message::CopyNoticeDone { source }
            }),
        ])
    }

    fn toggle_popup(&mut self) -> Task<cosmic::Action<Message>> {
        if let Some(id) = self.popup.take() {
            self.radar_expanded = false;
            self.expanded_size = None;
            clear_playback_wait_clock(&mut self.playback_wait_started);
            return destroy_popup(id);
        }
        self.radar_expanded = false;
        self.expanded_size = None;
        let Some(parent) = self.core.main_window_id() else {
            return Task::none();
        };
        let open_popup = cosmic::surface::surface_task(action::app_popup(
            |_| popup_live_settings(),
            move |app: &mut Self| {
                let id = Id::unique();
                app.popup = Some(id);
                let mut settings = app
                    .core
                    .applet
                    .get_popup_settings(parent, id, None, None, None);
                settings.positioner.size_limits = app.popup_limits();
                settings
            },
            None,
        ));
        if self.forecast.is_none() && self.config.has_weather_location() && !self.weather_loading {
            Task::batch([open_popup, self.start_weather_load(false)])
        } else {
            open_popup
        }
    }

    fn select_tab(&mut self, tab: PopupTab) -> Task<cosmic::Action<Message>> {
        let leaving_expanded_radar =
            self.radar_expanded && self.active_tab == PopupTab::Radar && tab != PopupTab::Radar;
        let leaving_radar = self.active_tab == PopupTab::Radar && tab != PopupTab::Radar;
        self.active_tab = tab;
        if leaving_radar {
            clear_playback_wait_clock(&mut self.playback_wait_started);
        }
        self.tab_model = if matches!(tab, PopupTab::Settings | PopupTab::Alerts | PopupTab::Air) {
            build_tab_model_none()
        } else {
            build_tab_model(tab)
        };
        let mut tasks = Vec::new();
        if leaving_expanded_radar {
            tasks.push(self.collapse_radar());
        }
        if tab == PopupTab::Radar {
            self.radar_opened = true;
            self.settings_watch_active = true;
            tasks.push(cosmic::task::future(async move {
                Message::SettingsAnimations(motion_settings::read_animations_enabled().await)
            }));
            if self.place.is_some() && (!self.map_ready() || self.frames_ready.is_empty()) {
                // Reuse cache when Flat already painted; only clear on a cold start.
                tasks.push(self.reload_map(!self.map_ready()));
            }
        }
        Task::batch(tasks)
    }

    fn expand_radar(&mut self, monitor: Option<Size>) -> Task<cosmic::Action<Message>> {
        let size = match monitor {
            Some(size) => Size::new(
                (size.width - RADAR_EXPAND_MARGIN).max(POPUP_WIDTH),
                (size.height - RADAR_EXPAND_MARGIN).max(POPUP_HEIGHT),
            ),
            None => Size::new(RADAR_EXPAND_FALLBACK_WIDTH, RADAR_EXPAND_FALLBACK_HEIGHT),
        };
        self.radar_expanded = true;
        self.expanded_size = Some(size);
        Task::batch([self.resize_popup(), self.apply_radar_size_change()])
    }

    fn collapse_radar(&mut self) -> Task<cosmic::Action<Message>> {
        self.radar_expanded = false;
        self.expanded_size = None;
        Task::batch([self.resize_popup(), self.apply_radar_size_change()])
    }

    /// `window::resize` does not reach an xdg popup. Size goes through the popup positioner.
    fn resize_popup(&self) -> Task<cosmic::Action<Message>> {
        let Some(id) = self.popup else {
            return Task::none();
        };
        let size = self.popup_size();
        set_popup_size(
            id,
            size.width.round().max(1.0) as u32,
            size.height.round().max(1.0) as u32,
        )
    }

    fn apply_radar_size_change(&mut self) -> Task<cosmic::Action<Message>> {
        let (view_width, view_height) = self.map_size();
        self.settled_width = view_width;
        self.settled_height = view_height;
        self.settle_now()
    }

    fn popup_limits(&self) -> Limits {
        let size = self.popup_size();
        Limits::NONE
            .min_width(size.width)
            .max_width(size.width)
            .min_height(size.height)
            .max_height(size.height)
    }

    fn popup_size(&self) -> Size {
        if self.radar_expanded {
            self.expanded_size.unwrap_or(Size::new(
                RADAR_EXPAND_FALLBACK_WIDTH,
                RADAR_EXPAND_FALLBACK_HEIGHT,
            ))
        } else {
            Size::new(POPUP_WIDTH, POPUP_HEIGHT)
        }
    }

    pub(crate) fn popup_container_limits(&self) -> Limits {
        self.popup_limits()
    }

    pub(crate) fn popup_width(&self) -> f32 {
        self.popup_size().width
    }

    pub(crate) fn popup_height(&self) -> f32 {
        self.popup_size().height
    }

    fn start_weather_load(&mut self, zip_changed: bool) -> Task<cosmic::Action<Message>> {
        self.generation = self.generation.wrapping_add(1);
        let generation = self.generation;
        self.weather_loading = true;
        self.refresh_failed = false;
        self.map_error = None;
        // A pollen request from the old generation will be dropped. Allow the
        // next weather load to start a fresh one.
        self.pollen.invalidate();
        self.airnow_generation = self.airnow_generation.wrapping_add(1);
        if self.airnow_key().is_none() {
            self.air_now = None;
        }
        if zip_changed {
            self.reset_map_state();
            self.place = None;
            self.forecast = None;
            self.alerts.clear();
            self.expanded_alerts.clear();
            self.air = None;
            self.air_now = None;
            self.air_unavailable = false;
            self.pollen.reset();
        }
        if !self.config.has_weather_location() {
            self.weather_loading = false;
            self.place = None;
            self.forecast = None;
            self.alerts.clear();
            self.expanded_alerts.clear();
            self.map_error = Some(coldfront_core::Error::InvalidZip.to_string());
            return Task::none();
        }
        let zip = self.config.zip.clone();
        let city = self.config.city.clone();
        let state_abbreviation = self.config.state_abbreviation.clone();
        let latitude = self.config.latitude;
        let longitude = self.config.longitude;
        cosmic::task::future(async move {
            let client = match HttpClient::new() {
                Ok(client) => client,
                Err(error) => {
                    return Message::PlaceFailed {
                        generation,
                        message: error.to_string(),
                    };
                }
            };
            match mapload::resolve_place_from_config(
                &client,
                &zip,
                &city,
                &state_abbreviation,
                latitude,
                longitude,
            )
            .await
            {
                Ok(place) => Message::PlaceReady { generation, place },
                Err(error) => Message::PlaceFailed {
                    generation,
                    message: error.to_string(),
                },
            }
        })
    }

    fn airnow_key(&self) -> Option<String> {
        configured_key("AIRNOW_API_KEY", &self.config.airnow_api_key)
    }

    fn start_air_now_load(&mut self) -> Task<cosmic::Action<Message>> {
        self.airnow_generation = self.airnow_generation.wrapping_add(1);
        let generation = self.airnow_generation;
        let Some(api_key) = self.airnow_key() else {
            self.air_now = None;
            return Task::none();
        };
        let Some(place) = self.place.clone() else {
            // An in-flight load resolves the place and starts AirNow.
            if self.weather_loading || !self.config.has_weather_location() {
                return Task::none();
            }
            return self.start_weather_load(false);
        };
        cosmic::task::future(async move {
            let client = match HttpClient::new() {
                Ok(client) => client,
                Err(_) => return Message::AirNowFailed,
            };
            match client
                .air_now(place.latitude, place.longitude, &api_key)
                .await
            {
                Ok(air) => Message::AirNowReady { generation, air },
                Err(_) => Message::AirNowFailed,
            }
        })
    }

    fn atmospore_key(&self) -> Option<String> {
        configured_key("ATMOSPORE_API_KEY", &self.config.atmospore_api_key)
    }

    /// One Atmospore call per rounded place and UTC day.
    fn pollen_key(&self) -> Option<PollenKey> {
        let place = self.place.as_ref()?;
        let (latitude, longitude) =
            coldfront_core::round_air_coordinates(place.latitude, place.longitude);
        Some(PollenKey {
            latitude,
            longitude,
            day: coldfront_core::pollen_today_utc(),
        })
    }

    fn load_pollen_if_stale(&mut self) -> Task<cosmic::Action<Message>> {
        if self.place.is_none() || self.forecast.is_none() {
            return Task::none();
        }
        let Some(key) = self.pollen_key() else {
            return Task::none();
        };
        if self.pollen.has_loaded(&key) || self.pollen.request == PollenRequest::Loading {
            return Task::none();
        }
        let Some(api_key) = self.atmospore_key() else {
            self.pollen.request = PollenRequest::NoKey;
            return Task::none();
        };
        // A restart reuses the day's success from disk before it spends a call.
        if !self.pollen.cache_checked {
            self.pollen.cache_checked = true;
            if let Some(forecast) = pollen_cache::load_for(key.latitude, key.longitude, &key.day) {
                self.pollen.adopt_cached(key, forecast);
                return Task::none();
            }
        }
        let pollen_generation = self.pollen.begin(key.clone());
        cosmic::task::future(async move {
            let client = match HttpClient::new() {
                Ok(client) => client,
                Err(_) => {
                    return Message::PollenFailed {
                        pollen_generation,
                        quota: false,
                    };
                }
            };
            let body = match client
                .pollen_body(key.latitude, key.longitude, &key.day, &api_key)
                .await
            {
                Ok(body) => body,
                Err(coldfront_core::Error::Upstream(429)) => {
                    return Message::PollenFailed {
                        pollen_generation,
                        quota: true,
                    };
                }
                Err(_) => {
                    return Message::PollenFailed {
                        pollen_generation,
                        quota: false,
                    };
                }
            };
            match coldfront_core::parse_pollen(&body) {
                Ok(forecast) => {
                    // A store failure is ignored; the reading still shows.
                    pollen_cache::store(key.latitude, key.longitude, &key.day, &body);
                    Message::PollenReady {
                        pollen_generation,
                        forecast,
                    }
                }
                Err(_) => Message::PollenFailed {
                    pollen_generation,
                    quota: false,
                },
            }
        })
    }

    fn run_geocode_search(&mut self, generation: u64) -> Task<cosmic::Action<Message>> {
        let trimmed = self.zip_draft.trim().to_string();
        if is_zip_lookup(&trimmed) || trimmed.is_empty() || !geocode_query_allowed(&trimmed) {
            self.geocode_hits.clear();
            self.geocode_hits_query.clear();
            self.geocode_loading = false;
            if !trimmed.is_empty() && !is_zip_lookup(&trimmed) && !geocode_query_allowed(&trimmed) {
                self.geocode_error = Some("no matching US cities found".into());
            } else {
                self.geocode_error = None;
            }
            return Task::none();
        }
        self.geocode_loading = true;
        self.geocode_hits.clear();
        self.geocode_hits_query.clear();
        cosmic::task::future(async move {
            let client = match HttpClient::new() {
                Ok(client) => client,
                Err(error) => {
                    return Message::GeocodeFailed {
                        generation,
                        message: error.to_string(),
                    };
                }
            };
            match client.search_cities(&trimmed).await {
                Ok(hits) => Message::GeocodeReady { generation, hits },
                Err(error) => Message::GeocodeFailed {
                    generation,
                    message: error.to_string(),
                },
            }
        })
    }

    fn save_location(&mut self) -> Task<cosmic::Action<Message>> {
        let trimmed = self.zip_draft.trim().to_string();
        if trimmed.is_empty() {
            self.map_error = Some(coldfront_core::Error::InvalidZip.to_string());
            return Task::none();
        }
        if is_us_zip(&trimmed) {
            self.config.zip = trimmed;
            self.config.clear_resolved_place();
            config::save(&self.config);
            self.geocode_hits.clear();
            self.geocode_error = None;
            return self.start_weather_load(true);
        }
        let hits_current = self.geocode_hits_query == trimmed;
        if hits_current && self.geocode_hits.len() == 1 {
            let place = place_from_geocode_hit(&self.geocode_hits[0]);
            self.config.apply_place(&place);
            config::save(&self.config);
            self.geocode_hits.clear();
            self.geocode_hits_query.clear();
            self.geocode_error = None;
            return self.start_weather_load(true);
        }
        if hits_current && self.geocode_hits.len() > 1 {
            self.geocode_error = Some("choose a city from the list".into());
            return Task::none();
        }
        self.geocode_error = Some("no matching US cities found".into());
        Task::none()
    }

    fn reset_map_state(&mut self) {
        self.map_generation = self.map_generation.wrapping_add(1);
        self.tile_cache.clear();
        self.tile_cache_epoch = self.tile_cache_epoch.wrapping_add(1);
        self.tile_inflight.clear();
        self.flat_ready = false;
        self.relief_paint_token = self.relief_paint_token.wrapping_add(1);
        self.relief_paint_inflight = false;
        self.relief_paint_pending = false;
        self.backfill_offsets_after_ready = None;
        self.map_handle = None;
        self.frames_ready.clear();
        self.pending_offsets.clear();
        self.lookback_batch_inflight = false;
        self.playback_wait_started = None;
        self.radar_tiles = 0;
        self.pan_x = 0.0;
        self.pan_y = 0.0;
        self.zoom = 7.0;
        self.settled_zoom = 7.0;
        self.settled_pan_x = 0.0;
        self.settled_pan_y = 0.0;
        self.settled_width = MAP_VIEW_WIDTH;
        self.settled_height = MAP_VIEW_HEIGHT;
        self.gesturing = false;
        self.shown_offset = 0;
        self.radar_opened = false;
        self.map_loading = false;
        self.relief_ground = None;
        self.relief_field = None;
        self.relief_pin = (0.5, 0.5);
        self.relief_empty = false;
        self.relief_camera = default_relief_camera(MAP_VIEW_WIDTH, MAP_VIEW_HEIGHT);
        self.rebuild_radar_frames();
    }

    fn rebuild_radar_frames(&mut self) {
        self.radar_frames = applet_radar_frames_lookback(self.radar_lookback);
    }

    fn reload_map(&mut self, clear_cache: bool) -> Task<cosmic::Action<Message>> {
        let Some(place) = self.place.clone() else {
            return Task::none();
        };
        self.map_generation = self.map_generation.wrapping_add(1);
        let generation = self.map_generation;
        self.lookback_batch_inflight = false;
        self.rebuild_radar_frames();
        if clear_cache {
            self.tile_cache.clear();
            self.tile_cache_epoch = self.tile_cache_epoch.wrapping_add(1);
            self.tile_inflight.clear();
            self.flat_ready = false;
            self.relief_paint_token = self.relief_paint_token.wrapping_add(1);
            self.relief_paint_inflight = false;
            self.relief_paint_pending = false;
            self.frames_ready.clear();
            self.playback_wait_started = None;
            self.map_handle = None;
            self.relief_ground = None;
            self.relief_field = None;
            self.relief_pin = (0.5, 0.5);
            self.relief_empty = false;
        }
        self.backfill_offsets_after_ready = None;
        // Keep the last map on screen while edge tiles refill after pan.
        self.map_loading = !self.flat_ready && self.map_handle.is_none();
        self.map_error = None;
        let kind = basemap_kind(&self.config);
        let zoom = self.zoom;
        let pan_x = self.pan_x;
        let pan_y = self.pan_y;
        let (view_width, view_height) = self.map_size();
        let pixel_ratio = self.pixel_ratio;
        let shown_offset = self.shown_offset;
        let frames = self.radar_frames.clone();
        let cache_epoch = self.tile_cache_epoch;
        let mut cache = self.tile_cache.clone();
        cosmic::task::future(async move {
            let client = match HttpClient::new() {
                Ok(client) => client,
                Err(error) => {
                    return Message::MapFailed {
                        generation,
                        message: error.to_string(),
                    };
                }
            };
            let latest = frames.last().map(|frame| frame.offset_minutes).unwrap_or(0);
            let first_offset = if frames
                .iter()
                .any(|frame| frame.offset_minutes == shown_offset)
            {
                shown_offset
            } else {
                latest
            };
            let request = mapload::MapRequest {
                latitude: place.latitude,
                longitude: place.longitude,
                zoom,
                pan_x,
                pan_y,
                view_width,
                view_height,
                pixel_ratio,
                offset_minutes: first_offset,
            };
            match mapload::ensure_map_frame(&client, &mut cache, &kind, &request, &frames).await {
                Ok(frame) => {
                    let mut pending: Vec<u32> = frames
                        .iter()
                        .rev()
                        .map(|item| item.offset_minutes)
                        .filter(|offset| *offset != first_offset)
                        .collect();
                    // Prefer the latest scan next when we loaded some other frame first.
                    if first_offset != latest
                        && let Some(index) = pending.iter().position(|offset| *offset == latest)
                    {
                        let value = pending.remove(index);
                        pending.push(value);
                    }
                    Message::MapReady {
                        generation,
                        cache_epoch,
                        zoom,
                        pan_x,
                        pan_y,
                        frame: Box::new(frame),
                        pending,
                        cache: Box::new(cache),
                    }
                }
                Err(error) => Message::MapFailed {
                    generation,
                    message: error.to_string(),
                },
            }
        })
    }

    fn load_next_frame(&mut self) -> Task<cosmic::Action<Message>> {
        let Some(&offset) = self.pending_offsets.last() else {
            return Task::none();
        };
        let Some(place) = self.place.clone() else {
            return Task::none();
        };
        let generation = self.map_generation;
        let cache_epoch = self.tile_cache_epoch;
        let kind = basemap_kind(&self.config);
        let zoom = self.zoom;
        let pan_x = self.pan_x;
        let pan_y = self.pan_y;
        let (view_width, view_height) = self.map_size();
        let pixel_ratio = self.pixel_ratio;
        let frames = self.radar_frames.clone();
        let mut cache = self.tile_cache.clone();
        cosmic::task::future(async move {
            let client = match HttpClient::new() {
                Ok(client) => client,
                Err(_) => {
                    return Message::FrameSkipped {
                        generation,
                        offset_minutes: offset,
                    };
                }
            };
            let request = mapload::MapRequest {
                latitude: place.latitude,
                longitude: place.longitude,
                zoom,
                pan_x,
                pan_y,
                view_width,
                view_height,
                pixel_ratio,
                offset_minutes: offset,
            };
            match mapload::ensure_map_frame(&client, &mut cache, &kind, &request, &frames).await {
                Ok(frame) => Message::OlderFrame {
                    generation,
                    cache_epoch,
                    zoom,
                    pan_x,
                    pan_y,
                    offset_minutes: offset,
                    frame: Box::new(frame),
                    cache: Box::new(cache),
                },
                Err(_) => Message::FrameSkipped {
                    generation,
                    offset_minutes: offset,
                },
            }
        })
    }

    fn finish_pending(&mut self, offset_minutes: u32) {
        if self.pending_offsets.last() == Some(&offset_minutes) {
            self.pending_offsets.pop();
        } else {
            self.pending_offsets
                .retain(|offset| *offset != offset_minutes);
        }
    }

    fn camera_matches(&self, zoom: f64, pan_x: f64, pan_y: f64) -> bool {
        (zoom - self.zoom).abs() < 1e-4
            && (pan_x - self.pan_x).abs() < 0.5
            && (pan_y - self.pan_y).abs() < 0.5
    }

    /// Present a settled frame when the camera still matches. Returns true when shown.
    fn apply_frame(&mut self, frame: LoadedFrame, zoom: f64, pan_x: f64, pan_y: f64) -> bool {
        self.mark_offset_playback_ready(frame.offset_minutes);
        // Only a fully covered offset may become the picture — not a partial tile count.
        if should_adopt_shown_offset(&self.frames_ready, frame.offset_minutes) {
            self.shown_offset = frame.offset_minutes;
        }
        if !self.camera_matches(zoom, pan_x, pan_y) {
            // Stale camera: keep the live snapshot; caller will settle again.
            return false;
        }
        if self.shown_offset != frame.offset_minutes {
            return false;
        }
        if frame.radar_tiles == 0 && self.map_ready() {
            // Keep the previous snapshot; do not paint pale holes over it.
            return false;
        }
        // Settled present requires full viewport coverage; partial tiles stay off-screen.
        if !self.offset_playback_ready(frame.offset_minutes) {
            return false;
        }
        if self.radar_mode == RadarMode::Relief {
            self.radar_tiles = frame.radar_tiles;
            // Async paint; keep prior handle until ReliefPainted lands.
            return self.map_handle.is_some() || frame.radar_tiles > 0 || self.flat_ready;
        }
        // Flat: tiles are already in cache; stage redraws from plan_tiles.
        self.radar_tiles = frame.radar_tiles;
        self.flat_ready = true;
        self.map_loading = false;
        self.settled_zoom = zoom;
        self.settled_pan_x = pan_x;
        self.settled_pan_y = pan_y;
        let (view_width, view_height) = self.map_size();
        self.settled_width = view_width;
        self.settled_height = view_height;
        true
    }

    fn present_snapshot(
        &mut self,
        width: u32,
        height: u32,
        pixels: Vec<u8>,
        zoom: f64,
        pan_x: f64,
        pan_y: f64,
    ) {
        let (view_width, view_height) = self.map_size();
        self.settled_zoom = zoom;
        self.settled_pan_x = pan_x;
        self.settled_pan_y = pan_y;
        self.settled_width = view_width;
        self.settled_height = view_height;
        self.map_handle = Some(cosmic::iced::widget::image::Handle::from_rgba(
            width, height, pixels,
        ));
    }

    fn present_current_snapshot(&mut self) {
        let Some(handle) = self.map_handle.clone() else {
            return;
        };
        let (view_width, view_height) = self.map_size();
        self.settled_zoom = self.zoom;
        self.settled_pan_x = self.pan_x;
        self.settled_pan_y = self.pan_y;
        self.settled_width = view_width;
        self.settled_height = view_height;
        self.map_handle = Some(handle);
    }

    fn begin_drag(&self, point: Point, orbit: bool) -> DragState {
        if orbit && self.radar_mode == RadarMode::Relief {
            DragState::Orbit {
                start: point,
                yaw: self.relief_camera.yaw,
                pitch: self.relief_camera.pitch,
            }
        } else {
            DragState::Pan {
                start: point,
                pan_x: self.pan_x,
                pan_y: self.pan_y,
            }
        }
    }

    /// Paint the shown offset from `tile_cache` at the live camera. Returns
    /// false when composition fails. During pan/zoom, still paint when radar
    /// tiles are missing so the stage stays filled (pale holes beat sliding
    /// the old bitmap off-screen).
    fn recompose_current(&mut self) -> bool {
        self.recompose_at_live_camera(self.gesturing)
    }

    fn recompose_at_live_camera(&mut self, fill_when_empty_radar: bool) -> bool {
        let Some(place) = &self.place else {
            return false;
        };
        let (view_width, view_height) = self.map_size();
        let (viewport, frac_scale) = mapload::viewport_for(
            place.latitude,
            place.longitude,
            self.zoom,
            self.pan_x,
            self.pan_y,
            view_width,
            view_height,
        );
        let kind = basemap_kind(&self.config);
        let present = mapload::PresentScale {
            frac_scale,
            view_width,
            view_height,
            pixel_ratio: self.pixel_ratio,
        };
        if self.radar_mode == RadarMode::Relief {
            let Ok((ground, radar, radar_tiles)) = mapload::compose_relief_layers(
                &self.tile_cache,
                &kind,
                &viewport,
                present,
                self.shown_offset,
            ) else {
                return false;
            };
            if radar_tiles == 0 && self.map_handle.is_some() && !fill_when_empty_radar {
                return false;
            }
            let (cols, rows) = echo_grid(radar.width, radar.height);
            let echoes = sample_echoes(&radar.pixels, radar.width, radar.height, cols, rows);
            self.relief_empty = echoes.is_empty();
            let field = build_echo_field(&echoes, cols, rows);
            let pin = (
                viewport.pin_x as f32 / viewport.view_width.max(1) as f32,
                viewport.pin_y as f32 / viewport.view_height.max(1) as f32,
            );
            self.radar_tiles = radar_tiles;
            self.relief_ground.replace(ground.clone());
            self.relief_field.replace(field.clone());
            self.relief_pin = pin;
            let painted = render_relief_with_pin(&ground, &field, &self.relief_camera, pin);
            self.present_snapshot(
                painted.width,
                painted.height,
                painted.pixels,
                self.zoom,
                self.pan_x,
                self.pan_y,
            );
            return true;
        }
        self.relief_empty = false;
        let Ok(frame) = mapload::compose_cached(
            &self.tile_cache,
            &kind,
            &viewport,
            present,
            self.shown_offset,
        ) else {
            return false;
        };
        if frame.radar_tiles == 0 && self.map_handle.is_some() && !fill_when_empty_radar {
            return false;
        }
        self.radar_tiles = frame.radar_tiles;
        self.present_snapshot(
            frame.width,
            frame.height,
            frame.pixels,
            self.zoom,
            self.pan_x,
            self.pan_y,
        );
        true
    }

    fn paint_relief_from_cache(&mut self) {
        let (Some(ground), Some(field)) = (&self.relief_ground, &self.relief_field) else {
            self.recompose_current();
            return;
        };
        let painted = render_relief_with_pin(ground, field, &self.relief_camera, self.relief_pin);
        let (view_width, view_height) = self.map_size();
        self.settled_width = view_width;
        self.settled_height = view_height;
        self.map_handle = Some(cosmic::iced::widget::image::Handle::from_rgba(
            painted.width,
            painted.height,
            painted.pixels,
        ));
    }

    /// Drop cached radar tiles and their playback state before a map reload.
    ///
    /// Radar tiles are cached by offset only, so a same-place reload would
    /// reuse the old scans and never request a new scan instant. Basemap tiles
    /// and the painted map stay.
    fn invalidate_radar_tiles(&mut self) {
        self.tile_cache.clear_radar();
        // In-flight tasks hold a pre-clear cache clone and must not merge it.
        self.tile_cache_epoch = self.tile_cache_epoch.wrapping_add(1);
        self.tile_inflight.clear();
        self.frames_ready.clear();
        self.pending_offsets.clear();
        self.playback_wait_started = None;
    }

    /// Fetch tiles for the current camera without blanking the shown map.
    ///
    /// First load still goes through `reload_map`. Later pan/zoom settles fill
    /// edge tiles for the shown frame and every frame already ready, then
    /// present once the camera is still.
    fn refresh_visible_map(&mut self) -> Task<cosmic::Action<Message>> {
        if !self.map_ready() || self.frames_ready.is_empty() {
            return self.reload_map(false);
        }
        let Some(place) = self.place.clone() else {
            return Task::none();
        };
        // Camera moved: drop stale ready offsets so playback cannot step onto holes.
        self.revalidate_frames_ready();
        self.map_generation = self.map_generation.wrapping_add(1);
        let generation = self.map_generation;
        self.lookback_batch_inflight = false;
        self.map_error = None;
        let kind = basemap_kind(&self.config);
        let zoom = self.zoom;
        let pan_x = self.pan_x;
        let pan_y = self.pan_y;
        let (view_width, view_height) = self.map_size();
        let pixel_ratio = self.pixel_ratio;
        let shown_offset = self.shown_offset;
        let frames = self.radar_frames.clone();
        let extra_offsets: Vec<u32> = self
            .frames_ready
            .iter()
            .copied()
            .filter(|offset| *offset != shown_offset)
            .collect();
        // Same order as reload_map: `.last()` loads next, so reverse chrono.
        let pending: Vec<u32> = self
            .radar_frames
            .iter()
            .rev()
            .map(|frame| frame.offset_minutes)
            .filter(|offset| !self.frames_ready.contains(offset) && *offset != shown_offset)
            .collect();
        self.backfill_offsets_after_ready = Some(extra_offsets);
        let cache_epoch = self.tile_cache_epoch;
        let mut cache = self.tile_cache.clone();
        cosmic::task::future(async move {
            let client = match HttpClient::new() {
                Ok(client) => client,
                Err(error) => {
                    return Message::MapFailed {
                        generation,
                        message: error.to_string(),
                    };
                }
            };
            let request = mapload::MapRequest {
                latitude: place.latitude,
                longitude: place.longitude,
                zoom,
                pan_x,
                pan_y,
                view_width,
                view_height,
                pixel_ratio,
                offset_minutes: shown_offset,
            };
            match mapload::ensure_map_frames(&client, &mut cache, &kind, &request, &[], &frames)
                .await
            {
                Ok(frame) => Message::MapReady {
                    generation,
                    cache_epoch,
                    zoom,
                    pan_x,
                    pan_y,
                    frame: Box::new(frame),
                    pending,
                    cache: Box::new(cache),
                },
                Err(error) => Message::MapFailed {
                    generation,
                    message: error.to_string(),
                },
            }
        })
    }

    fn advance_radar_allowed(&self) -> bool {
        advance_radar_tick_allowed(
            self.popup.is_some(),
            self.active_tab == PopupTab::Radar,
            self.playing,
        )
    }

    fn advance_radar(&mut self) -> Task<cosmic::Action<Message>> {
        if !self.advance_radar_allowed() {
            return Task::none();
        }
        let full: Vec<u32> = self
            .radar_frames
            .iter()
            .map(|frame| frame.offset_minutes)
            .collect();
        let ready: HashSet<u32> = self.frames_ready.iter().copied().collect();
        let pending_before: HashSet<u32> = self.pending_offsets.iter().copied().collect();
        let mut pending = pending_before.clone();
        let stall_ms = u64::from(PLAYBACK_PENDING_STALL_MS);
        let step = playback_advance_tick(
            &mut self.playback_wait_started,
            &mut pending,
            Instant::now(),
            &full,
            &ready,
            self.shown_offset,
            stall_ms,
        );
        for offset in pending_before {
            if !pending.contains(&offset) {
                self.finish_pending(offset);
            }
        }
        match step {
            PlaybackStep::Wait => {
                if !self.pending_offsets.is_empty() && !self.lookback_batch_inflight {
                    return self.load_lookback_batch();
                }
                Task::none()
            }
            PlaybackStep::Stay => Task::none(),
            PlaybackStep::Advance(next_offset) => {
                let (next_shown, deferred) =
                    playback_advance_during_gesture(self.gesturing, self.shown_offset, next_offset);
                if let Some(offset) = deferred {
                    self.deferred_shown_offset = Some(offset);
                    return self.schedule_settle();
                }
                self.shown_offset = next_shown;
                // Cache-only paint. settle_now bumps map_generation and cancels in-flight
                // fullscreen refreshes, which freezes playback on large maps.
                self.gesturing = false;
                if self.radar_mode == RadarMode::Flat {
                    let plan = self.stage_plan();
                    self.radar_tiles = plan.radar_tiles;
                    if self.offset_playback_ready(self.shown_offset) {
                        self.flat_ready = true;
                        self.map_loading = false;
                        return Task::none();
                    }
                    return self.schedule_settle();
                }
                if self.recompose_current() {
                    return Task::none();
                }
                // No tiles at this camera yet (pan/zoom before lookback settle).
                self.schedule_settle()
            }
        }
    }

    fn apply_deferred_shown_offset(&mut self) {
        if !should_apply_deferred_shown_offset(self.playing, self.deferred_shown_offset) {
            self.deferred_shown_offset = None;
            return;
        }
        let Some(offset) = self.deferred_shown_offset.take() else {
            return;
        };
        if deferred_offset_in_radar_frames(Some(offset), &self.radar_frames) {
            self.shown_offset = offset;
        }
    }

    fn nudge_zoom(&mut self, steps: f64) -> Task<cosmic::Action<Message>> {
        let (view_width, view_height) = self.map_size();
        let origin_x = f64::from(view_width) / 2.0;
        let origin_y = f64::from(view_height) / 2.0;
        let next = zoom_toward(
            GestureCamera {
                zoom: self.zoom,
                pan_x: self.pan_x,
                pan_y: self.pan_y,
            },
            self.zoom + steps,
            origin_x,
            origin_y,
            f64::from(view_width),
            f64::from(view_height),
        );
        if (next.zoom - self.zoom).abs() < 1e-6 {
            return Task::none();
        }
        self.zoom = next.zoom;
        self.pan_x = next.pan_x;
        self.pan_y = next.pan_y;
        self.paint_gesture()
    }

    fn handle_scroll(&mut self, delta: ScrollDelta) -> Task<cosmic::Action<Message>> {
        let (view_width, view_height) = self.map_size();
        let width = f64::from(view_width);
        let height = f64::from(view_height);
        let (origin_x, origin_y) = self
            .pointer
            .map(|point| (f64::from(point.x), f64::from(point.y)))
            .unwrap_or((width / 2.0, height / 2.0));
        match delta {
            ScrollDelta::Lines { y, .. } => {
                if y == 0.0 {
                    return Task::none();
                }
                let pixels = f64::from(y) * 16.0;
                let next = zoom_toward(
                    GestureCamera {
                        zoom: self.zoom,
                        pan_x: self.pan_x,
                        pan_y: self.pan_y,
                    },
                    self.zoom - pixels * 0.008,
                    origin_x,
                    origin_y,
                    width,
                    height,
                );
                self.zoom = next.zoom;
                self.pan_x = next.pan_x;
                self.pan_y = next.pan_y;
                self.paint_gesture()
            }
            ScrollDelta::Pixels { x, y } => {
                if self.ctrl_held {
                    if y == 0.0 {
                        return Task::none();
                    }
                    let next = zoom_toward(
                        GestureCamera {
                            zoom: self.zoom,
                            pan_x: self.pan_x,
                            pan_y: self.pan_y,
                        },
                        self.zoom - f64::from(y) * 0.008,
                        origin_x,
                        origin_y,
                        width,
                        height,
                    );
                    self.zoom = next.zoom;
                    self.pan_x = next.pan_x;
                    self.pan_y = next.pan_y;
                    // Same coalesced cache paint as pan. A compose per touchpad
                    // event cannot keep up, and `board_transform` scales the last
                    // frame toward the new zoom until the next paint lands.
                    self.paint_gesture()
                } else {
                    self.pan_x += f64::from(x);
                    self.pan_y += f64::from(y);
                    self.paint_gesture()
                }
            }
        }
    }

    /// Mark the camera live. Flat redraws from the tile stage; Relief paints on a
    /// throttle. Live tile fetch fills newly exposed tiles while gesturing.
    fn paint_gesture(&mut self) -> Task<cosmic::Action<Message>> {
        self.gesturing = true;
        self.gesture_hint = false;
        let mut tasks = vec![self.schedule_settle(), self.request_live_tiles()];
        if matches!(self.drag, Some(DragState::Orbit { .. })) {
            let now = Instant::now();
            if relief_orbit_paint_due(self.relief_orbit_paint_at, now) {
                self.relief_orbit_paint_at = Some(now);
                self.paint_relief_from_cache();
            }
        } else if self.radar_mode == RadarMode::Relief {
            tasks.push(self.schedule_relief_paint(false));
        } else if self.radar_mode == RadarMode::Flat {
            let plan = self.stage_plan();
            self.radar_tiles = plan.radar_tiles;
            if self.flat_ready || plan.radar_tiles > 0 {
                self.flat_ready = true;
                self.map_loading = false;
            }
        }
        Task::batch(tasks)
    }

    fn schedule_settle(&mut self) -> Task<cosmic::Action<Message>> {
        self.settle_token = self.settle_token.wrapping_add(1);
        let token = self.settle_token;
        cosmic::task::future(async move {
            tokio::time::sleep(MAP_SETTLE).await;
            Message::MapSettle(token)
        })
    }

    fn settle_now(&mut self) -> Task<cosmic::Action<Message>> {
        self.gesturing = false;
        self.settle_token = self.settle_token.wrapping_add(1);
        self.apply_deferred_shown_offset();
        let refresh = self.refresh_visible_map();
        if self.radar_mode == RadarMode::Relief {
            return Task::batch([refresh, self.schedule_relief_paint(true)]);
        }
        refresh
    }

    fn request_live_tiles(&mut self) -> Task<cosmic::Action<Message>> {
        let now = Instant::now();
        if self
            .last_live_fetch_at
            .is_some_and(|last| now.duration_since(last) < LIVE_FETCH)
        {
            return Task::none();
        }
        let Some(place) = self.place.clone() else {
            return Task::none();
        };
        self.last_live_fetch_at = Some(now);
        let kind = basemap_kind(&self.config);
        let request = mapload::MapRequest {
            latitude: place.latitude,
            longitude: place.longitude,
            zoom: self.zoom,
            pan_x: self.pan_x,
            pan_y: self.pan_y,
            view_width: self.map_size().0,
            view_height: self.map_size().1,
            pixel_ratio: self.pixel_ratio,
            offset_minutes: self.shown_offset,
        };
        let frames = self.radar_frames.clone();
        let jobs = mapload::live_fetch_jobs(
            &self.tile_cache,
            &kind,
            &request,
            &frames,
            &self.tile_inflight,
        );
        if jobs.is_empty() {
            return Task::none();
        }
        let keys: Vec<TileKey> = jobs.iter().map(|(key, _, _)| *key).collect();
        for key in &keys {
            self.tile_inflight.insert(*key);
        }
        let cache_epoch = self.tile_cache_epoch;
        let mut cache = self.tile_cache.clone();
        cosmic::task::future(async move {
            let Ok(client) = HttpClient::new() else {
                return Message::TilesFetched {
                    cache_epoch,
                    keys,
                    cache: Box::new(cache),
                };
            };
            mapload::fetch_tile_jobs(&client, &mut cache, jobs).await;
            Message::TilesFetched {
                cache_epoch,
                keys,
                cache: Box::new(cache),
            }
        })
    }

    fn schedule_relief_paint(&mut self, force: bool) -> Task<cosmic::Action<Message>> {
        let now = Instant::now();
        if self.relief_paint_inflight {
            // One active paint; remember to run again with the latest camera.
            self.relief_paint_pending = true;
            return Task::none();
        }
        if !force
            && self
                .last_relief_paint_at
                .is_some_and(|last| now.duration_since(last) < RELIEF_PAINT)
        {
            self.relief_paint_pending = true;
            return Task::none();
        }
        let Some(place) = self.place.clone() else {
            return Task::none();
        };
        self.relief_paint_pending = false;
        self.relief_paint_inflight = true;
        self.last_relief_paint_at = Some(now);
        self.relief_paint_token = self.relief_paint_token.wrapping_add(1);
        let token = self.relief_paint_token;
        let map_generation = self.map_generation;
        let cache_epoch = self.tile_cache_epoch;
        let kind = basemap_kind(&self.config);
        let zoom = self.zoom;
        let pan_x = self.pan_x;
        let pan_y = self.pan_y;
        let (view_width, view_height) = self.map_size();
        let pixel_ratio = self.pixel_ratio;
        let shown_offset = self.shown_offset;
        let relief_camera = self.relief_camera;
        let cache = self.tile_cache.clone();
        cosmic::task::future(async move {
            let (viewport, frac_scale) = mapload::viewport_for_live(
                place.latitude,
                place.longitude,
                zoom,
                pan_x,
                pan_y,
                view_width,
                view_height,
            );
            let present = mapload::PresentScale {
                frac_scale,
                view_width,
                view_height,
                pixel_ratio,
            };
            let Ok((ground, radar, radar_tiles)) =
                mapload::compose_relief_layers(&cache, &kind, &viewport, present, shown_offset)
            else {
                return Message::ReliefPainted {
                    token,
                    map_generation,
                    cache_epoch,
                    offset_minutes: shown_offset,
                    zoom,
                    pan_x,
                    pan_y,
                    width: 1,
                    height: 1,
                    pixels: vec![0; 4],
                    ground: Raster {
                        width: 1,
                        height: 1,
                        pixels: vec![0; 4],
                    },
                    field: EchoField {
                        cols: 1,
                        rows: 1,
                        height: vec![0.0],
                        color: vec![0.0, 0.0, 0.0],
                    },
                    pin: (0.5, 0.5),
                    radar_tiles: 0,
                    empty: true,
                };
            };
            let (cols, rows) = echo_grid(radar.width, radar.height);
            let echoes = sample_echoes(&radar.pixels, radar.width, radar.height, cols, rows);
            let empty = echoes.is_empty();
            let field = build_echo_field(&echoes, cols, rows);
            let pin = (
                viewport.pin_x as f32 / viewport.view_width.max(1) as f32,
                viewport.pin_y as f32 / viewport.view_height.max(1) as f32,
            );
            let painted = render_relief_with_pin(&ground, &field, &relief_camera, pin);
            Message::ReliefPainted {
                token,
                map_generation,
                cache_epoch,
                offset_minutes: shown_offset,
                zoom,
                pan_x,
                pan_y,
                width: painted.width,
                height: painted.height,
                pixels: painted.pixels,
                ground,
                field,
                pin,
                radar_tiles,
                empty,
            }
        })
    }

    pub(crate) fn stage_plan(&self) -> StagePlan {
        let Some(place) = &self.place else {
            return StagePlan {
                basemap: Vec::new(),
                radar: Vec::new(),
                pin: Point::ORIGIN,
                radar_tiles: 0,
            };
        };
        let (view_width, view_height) = self.map_size();
        let radar_fallbacks = allow_radar_zoom_fallbacks(
            self.gesturing,
            self.offset_playback_ready(self.shown_offset),
        );
        stage::plan_tiles(
            &self.tile_cache,
            &basemap_kind(&self.config),
            place,
            GestureCamera {
                zoom: self.zoom,
                pan_x: self.pan_x,
                pan_y: self.pan_y,
            },
            view_width,
            view_height,
            self.shown_offset,
            radar_fallbacks,
        )
    }

    /// Playback may step onto this offset only when every viewport radar tile is cached.
    fn offset_playback_ready(&self, offset_minutes: u32) -> bool {
        let Some(place) = &self.place else {
            return false;
        };
        let (view_width, view_height) = self.map_size();
        let (viewport, _) = mapload::viewport_for(
            place.latitude,
            place.longitude,
            self.zoom,
            self.pan_x,
            self.pan_y,
            view_width,
            view_height,
        );
        self.tile_cache
            .viewport_offset_radar_ready(&viewport, offset_minutes)
    }

    fn mark_offset_playback_ready(&mut self, offset_minutes: u32) {
        if !self.offset_playback_ready(offset_minutes) {
            return;
        }
        if !self.frames_ready.contains(&offset_minutes) {
            self.frames_ready.push(offset_minutes);
            self.frames_ready.sort_unstable();
        }
    }

    /// Drop ready offsets that are no longer fully covered after a camera move.
    fn revalidate_frames_ready(&mut self) {
        let still_ready: HashSet<u32> = self
            .frames_ready
            .iter()
            .copied()
            .filter(|offset| self.offset_playback_ready(*offset))
            .collect();
        revalidate_ready_offsets(
            &mut self.frames_ready,
            &mut self.pending_offsets,
            |offset| still_ready.contains(&offset),
        );
    }

    /// True when Flat or Relief has something to show (tiles or a Relief bitmap).
    pub(crate) fn map_ready(&self) -> bool {
        self.flat_ready || self.map_handle.is_some()
    }

    pub(crate) fn flat_stage_ready(&self) -> bool {
        self.flat_ready
    }

    fn schedule_prefetch(&mut self) -> Task<cosmic::Action<Message>> {
        let Some(place) = self.place.clone() else {
            return Task::none();
        };
        let kind = basemap_kind(&self.config);
        let zoom = self.zoom;
        let pan_x = self.pan_x;
        let pan_y = self.pan_y;
        let (view_width, view_height) = self.map_size();
        let pixel_ratio = self.pixel_ratio;
        let shown_offset = self.shown_offset;
        let full: Vec<u32> = self
            .radar_frames
            .iter()
            .map(|frame| frame.offset_minutes)
            .collect();
        let ready: std::collections::HashSet<u32> = self.frames_ready.iter().copied().collect();
        let pending: std::collections::HashSet<u32> =
            self.pending_offsets.iter().copied().collect();
        let next_offset = match next_playback_step(&full, &ready, &pending, shown_offset) {
            PlaybackStep::Advance(offset) => Some(offset),
            PlaybackStep::Wait | PlaybackStep::Stay => None,
        };
        let generation = self.map_generation;
        let cache_epoch = self.tile_cache_epoch;
        let frames = self.radar_frames.clone();
        let mut cache = self.tile_cache.clone();
        cosmic::task::future(async move {
            let Ok(client) = HttpClient::new() else {
                return Message::PrefetchDone {
                    generation,
                    cache_epoch,
                    cache: Box::new(cache),
                };
            };
            let request = mapload::MapRequest {
                latitude: place.latitude,
                longitude: place.longitude,
                zoom,
                pan_x,
                pan_y,
                view_width,
                view_height,
                pixel_ratio,
                offset_minutes: shown_offset,
            };
            mapload::prefetch_around(&client, &mut cache, &kind, &request, &frames, next_offset)
                .await;
            Message::PrefetchDone {
                generation,
                cache_epoch,
                cache: Box::new(cache),
            }
        })
    }

    fn spawn_backfill_offsets(&mut self, extra_offsets: Vec<u32>) -> Task<cosmic::Action<Message>> {
        let Some(place) = self.place.clone() else {
            return Task::none();
        };
        let generation = self.map_generation;
        let cache_epoch = self.tile_cache_epoch;
        let kind = basemap_kind(&self.config);
        let zoom = self.zoom;
        let pan_x = self.pan_x;
        let pan_y = self.pan_y;
        let (view_width, view_height) = self.map_size();
        let pixel_ratio = self.pixel_ratio;
        let shown_offset = self.shown_offset;
        let frames = self.radar_frames.clone();
        let mut cache = self.tile_cache.clone();
        cosmic::task::future(async move {
            let Ok(client) = HttpClient::new() else {
                return Message::PrefetchDone {
                    generation,
                    cache_epoch,
                    cache: Box::new(cache),
                };
            };
            let request = mapload::MapRequest {
                latitude: place.latitude,
                longitude: place.longitude,
                zoom,
                pan_x,
                pan_y,
                view_width,
                view_height,
                pixel_ratio,
                offset_minutes: shown_offset,
            };
            mapload::backfill_viewport_offsets(
                &client,
                &mut cache,
                &kind,
                &request,
                &extra_offsets,
                &frames,
            )
            .await;
            Message::PrefetchDone {
                generation,
                cache_epoch,
                cache: Box::new(cache),
            }
        })
    }

    /// Affine from the settled snapshot to the live camera for the radar canvas.
    pub(crate) fn board_transform(&self) -> SnapshotTransform {
        let (view_width, view_height) = self.map_size();
        snapshot_transform(
            GestureCamera {
                zoom: self.settled_zoom,
                pan_x: self.settled_pan_x,
                pan_y: self.settled_pan_y,
            },
            GestureCamera {
                zoom: self.zoom,
                pan_x: self.pan_x,
                pan_y: self.pan_y,
            },
            f64::from(view_width),
            f64::from(view_height),
        )
    }

    pub(crate) fn settled_map_size(&self) -> (u32, u32) {
        (self.settled_width, self.settled_height)
    }

    pub(crate) fn panel_icon(&self) -> &'static str {
        self.forecast
            .as_ref()
            .map(|forecast| {
                let info = current_display_condition(forecast);
                symbolic_icon(display_icon_for_condition(info, forecast.current.is_day))
            })
            .unwrap_or("weather-clear-symbolic")
    }

    pub(crate) fn panel_temperature(&self) -> Option<String> {
        let forecast = self.forecast.as_ref()?;
        Some(format_panel_temperature(
            forecast.current.temperature_c,
            self.config.fahrenheit,
        ))
    }

    pub(crate) fn unit_suffix(&self) -> &'static str {
        if self.config.fahrenheit { "F" } else { "C" }
    }

    pub(crate) fn tooltip(&self) -> String {
        match (&self.place, self.panel_temperature()) {
            (Some(place), Some(temp)) => format!("{} {temp}", place.city),
            _ => fl!("tooltip-empty"),
        }
    }

    pub(crate) fn basemap_caption(&self) -> String {
        match basemap_kind(&self.config) {
            BasemapKind::MapTiler { .. } => fl!("basemap-maptiler"),
            BasemapKind::Osm => fl!("basemap-osm"),
            BasemapKind::None => fl!("basemap-none"),
        }
    }

    pub(crate) fn frame_index(&self) -> u32 {
        self.radar_frames
            .iter()
            .position(|frame| frame.offset_minutes == self.shown_offset)
            .unwrap_or(0) as u32
    }

    pub(crate) fn frame_count(&self) -> u32 {
        self.radar_frames.len().saturating_sub(1) as u32
    }

    pub(crate) fn radar_speed_label(&self) -> String {
        format!("{}×", self.radar_speed.multiplier())
    }

    pub(crate) fn radar_lookback_label(&self) -> String {
        format!("{}h", self.radar_lookback.hours())
    }

    fn frame_offset_at(&self, index: usize) -> Option<u32> {
        self.radar_frames
            .get(index)
            .map(|frame| frame.offset_minutes)
    }

    /// Grow or shrink the playback list without clearing the tile cache.
    fn apply_lookback_change(&mut self) -> Task<cosmic::Action<Message>> {
        let allowed: Vec<u32> = self
            .radar_frames
            .iter()
            .map(|frame| frame.offset_minutes)
            .collect();
        let (pending, ready, shown) = merge_lookback_offsets(
            &allowed,
            &self.pending_offsets,
            &self.frames_ready,
            self.shown_offset,
        );
        self.pending_offsets = pending;
        self.frames_ready = ready;
        let shown_changed = shown != self.shown_offset;
        self.shown_offset = shown;
        if !self.radar_opened || self.place.is_none() {
            return Task::none();
        }
        if shown_changed {
            if self.gesturing {
                return self.schedule_settle();
            }
            return self.settle_now();
        }
        if self.pending_offsets.is_empty() {
            return Task::none();
        }
        self.load_lookback_batch()
    }

    /// Fetch every pending lookback offset at the current camera in one pass.
    fn load_lookback_batch(&mut self) -> Task<cosmic::Action<Message>> {
        if self.pending_offsets.is_empty() || self.lookback_batch_inflight {
            return Task::none();
        }
        let Some(place) = self.place.clone() else {
            return Task::none();
        };
        self.lookback_batch_inflight = true;
        let generation = self.map_generation;
        let cache_epoch = self.tile_cache_epoch;
        let kind = basemap_kind(&self.config);
        let zoom = self.zoom;
        let pan_x = self.pan_x;
        let pan_y = self.pan_y;
        let (view_width, view_height) = self.map_size();
        let pixel_ratio = self.pixel_ratio;
        let shown_offset = self.shown_offset;
        let frames = self.radar_frames.clone();
        let attempted = self.pending_offsets.clone();
        let mut cache = self.tile_cache.clone();
        cosmic::task::future(async move {
            let Ok(client) = HttpClient::new() else {
                return Message::LookbackBatch {
                    generation,
                    cache_epoch,
                    newly_ready: Vec::new(),
                    attempted,
                    fetched: false,
                    cache: Box::new(cache),
                };
            };
            let request = mapload::MapRequest {
                latitude: place.latitude,
                longitude: place.longitude,
                zoom,
                pan_x,
                pan_y,
                view_width,
                view_height,
                pixel_ratio,
                offset_minutes: shown_offset,
            };
            let _ = mapload::ensure_map_frames(&client, &mut cache, &kind, &request, &[], &frames)
                .await;
            mapload::backfill_viewport_offsets(
                &client, &mut cache, &kind, &request, &attempted, &frames,
            )
            .await;
            let (viewport, frac_scale) = mapload::viewport_for(
                place.latitude,
                place.longitude,
                zoom,
                pan_x,
                pan_y,
                view_width,
                view_height,
            );
            let present = mapload::PresentScale {
                frac_scale,
                view_width,
                view_height,
                pixel_ratio,
            };
            let newly_ready =
                mapload::lookback_ready_offsets(&cache, &kind, &viewport, present, &attempted);
            Message::LookbackBatch {
                generation,
                cache_epoch,
                newly_ready,
                attempted,
                fetched: true,
                cache: Box::new(cache),
            }
        })
    }

    pub(crate) fn current_frame_label(&self) -> String {
        frame_label(self.shown_offset)
    }

    pub(crate) fn current_frame_clock(&self) -> String {
        let instant = self
            .radar_frames
            .iter()
            .find(|frame| frame.offset_minutes == self.shown_offset)
            .or_else(|| self.radar_frames.last())
            .map(|frame| frame.instant);
        let Some(instant) = instant else {
            return String::new();
        };
        let zone = self
            .forecast
            .as_ref()
            .map(|forecast| forecast.timezone.as_str());
        format_radar_clock(instant, zone)
    }

    pub(crate) fn map_size(&self) -> (u32, u32) {
        if self.radar_expanded {
            let size = self.popup_size();
            // Timeline sits on the map. Reserve header, tabs, and caption only.
            (
                (size.width - 48.0).max(400.0) as u32,
                (size.height - 200.0).max(240.0) as u32,
            )
        } else {
            (MAP_VIEW_WIDTH, MAP_VIEW_HEIGHT)
        }
    }

    pub(crate) fn dragging(&self) -> bool {
        self.drag.is_some()
    }

    pub(crate) fn gesture_low_res(&self) -> bool {
        false
    }

    /// Show the pan/zoom hint until the first map gesture paints a frame.
    pub(crate) fn show_gesture_hint(&self) -> bool {
        self.gesture_hint && self.map_ready()
    }

    pub(crate) fn current_frame_caption(&self) -> String {
        let mut label = self.current_frame_label();
        if self.radar_mode == RadarMode::Relief {
            label.push_str(" · ");
            label.push_str(&fl!("radar-relief"));
        }
        label
    }
}

fn frame_label(offset: u32) -> String {
    if offset == 0 {
        fl!("latest-scan")
    } else {
        fl!("minutes-ago", minutes = i64::from(offset))
    }
}

/// Merge pending and ready offsets when lookback changes.
///
/// Growing appends missing offsets behind the current pending queue (latest-first
/// via the allowed list order). Shrinking drops offsets outside the new list.
pub(crate) fn merge_lookback_offsets(
    allowed: &[u32],
    pending: &[u32],
    ready: &[u32],
    shown_offset: u32,
) -> (Vec<u32>, Vec<u32>, u32) {
    let allowed_set: std::collections::HashSet<u32> = allowed.iter().copied().collect();
    let ready: Vec<u32> = ready
        .iter()
        .copied()
        .filter(|offset| allowed_set.contains(offset))
        .collect();
    let mut pending: Vec<u32> = pending
        .iter()
        .copied()
        .filter(|offset| allowed_set.contains(offset))
        .collect();
    // Allowed is oldest→newest; reverse so `.last()` loads nearer frames first.
    for offset in allowed.iter().rev().copied() {
        if ready.contains(&offset) || pending.contains(&offset) {
            continue;
        }
        pending.insert(0, offset);
    }
    let shown = if allowed_set.contains(&shown_offset) {
        shown_offset
    } else {
        allowed.last().copied().unwrap_or(0)
    };
    // Do not queue the frame already on screen.
    pending.retain(|offset| *offset != shown);
    (pending, ready, shown)
}

fn build_tab_model(active: PopupTab) -> segmented_button::SingleSelectModel {
    let mut model = segmented_button::SingleSelectModel::default();
    for (tab, label) in [
        (PopupTab::Current, fl!("tab-current")),
        (PopupTab::Radar, fl!("tab-radar")),
        (PopupTab::Hourly, fl!("tab-hourly")),
        (PopupTab::Forecast, fl!("tab-forecast")),
    ] {
        let id = model.insert().text(label).data(tab).id();
        if active == tab {
            model.activate(id);
        }
    }
    model
}

pub(crate) fn format_panel_temperature(celsius: f64, fahrenheit: bool) -> String {
    let value = display_temperature(celsius, fahrenheit);
    let unit = if fahrenheit { "F" } else { "C" };
    format!("{value}°{unit}")
}

fn build_tab_model_none() -> segmented_button::SingleSelectModel {
    let mut model = segmented_button::SingleSelectModel::default();
    for (tab, label) in [
        (PopupTab::Current, fl!("tab-current")),
        (PopupTab::Radar, fl!("tab-radar")),
        (PopupTab::Hourly, fl!("tab-hourly")),
        (PopupTab::Forecast, fl!("tab-forecast")),
    ] {
        model.insert().text(label).data(tab);
    }
    model
}

fn build_unit_model(fahrenheit: bool) -> segmented_button::SingleSelectModel {
    let mut model = segmented_button::SingleSelectModel::default();
    let f_id = model.insert().text(fl!("fahrenheit")).data(true).id();
    let c_id = model.insert().text(fl!("celsius")).data(false).id();
    if fahrenheit {
        model.activate(f_id);
    } else {
        model.activate(c_id);
    }
    model
}

fn location_draft(config: &Config) -> String {
    if !config.city.is_empty() {
        if config.state_abbreviation.is_empty() {
            return config.city.clone();
        }
        return format!("{}, {}", config.city, config.state_abbreviation);
    }
    config.zip.clone()
}

fn location_changed(previous: &Config, next: &Config) -> bool {
    previous.zip != next.zip
        || previous.city != next.city
        || previous.state_abbreviation != next.state_abbreviation
        || previous.latitude != next.latitude
        || previous.longitude != next.longitude
}

fn spawn_weather_fetch(generation: u64, place: Place) -> Task<cosmic::Action<Message>> {
    cosmic::task::future(async move {
        let client = match HttpClient::new() {
            Ok(client) => client,
            Err(error) => {
                return Message::WeatherFailed {
                    generation,
                    message: error.to_string(),
                };
            }
        };
        match mapload::load_weather_at_place(&client, &place).await {
            Ok(bundle) => Message::WeatherReady(Box::new(WeatherLoaded { generation, bundle })),
            Err(error) => Message::WeatherFailed {
                generation,
                message: error.to_string(),
            },
        }
    })
}

fn spawn_air_quality_fetch(
    generation: u64,
    latitude: f64,
    longitude: f64,
) -> Task<cosmic::Action<Message>> {
    cosmic::task::future(async move {
        let client = match HttpClient::new() {
            Ok(client) => client,
            Err(_) => return Message::AirFailed { generation },
        };
        match client.air_quality(latitude, longitude).await {
            Ok(air) => Message::AirReady { generation, air },
            Err(_) => Message::AirFailed { generation },
        }
    })
}

fn configured_key(env_name: &str, saved: &str) -> Option<String> {
    let from_env = std::env::var(env_name).ok();
    from_env
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .or_else(|| {
            let trimmed = saved.trim();
            (!trimmed.is_empty()).then_some(trimmed)
        })
        .map(str::to_string)
}

pub(crate) fn basemap_kind(config: &Config) -> BasemapKind {
    // The raster style follows the COSMIC appearance so a dark desktop gets a
    // dark map instead of a pale one.
    let dark = cosmic::theme::is_dark();
    if let Some(key) = configured_key("MAPTILER_API_KEY", &config.maptiler_api_key) {
        return BasemapKind::MapTiler { key, dark };
    }
    if config.allow_osm_basemap {
        BasemapKind::Osm
    } else {
        BasemapKind::None
    }
}

pub(crate) fn prefetch_absorb_allowed(task_generation: u64, current_generation: u64) -> bool {
    task_generation == current_generation
}

pub(crate) fn apply_air_ready(
    task_generation: u64,
    current_generation: u64,
    air: &mut Option<coldfront_core::AirQuality>,
    air_unavailable: &mut bool,
    payload: coldfront_core::AirQuality,
) -> bool {
    if task_generation != current_generation {
        return false;
    }
    *air = Some(payload);
    *air_unavailable = false;
    true
}

pub(crate) fn apply_air_failed(
    task_generation: u64,
    current_generation: u64,
    air: &mut Option<coldfront_core::AirQuality>,
    air_unavailable: &mut bool,
) -> bool {
    if task_generation != current_generation {
        return false;
    }
    *air_unavailable = true;
    air.is_some()
}

pub(crate) fn apply_air_now_ready(
    task_generation: u64,
    current_generation: u64,
    air_now: &mut Option<coldfront_core::AirNowCurrent>,
    payload: Option<coldfront_core::AirNowCurrent>,
) -> bool {
    if task_generation != current_generation {
        return false;
    }
    *air_now = payload;
    true
}

pub(crate) fn cache_absorb_allowed(task_epoch: u64, current_epoch: u64) -> bool {
    task_epoch == current_epoch
}

pub(crate) fn relief_orbit_paint_due(last: Option<Instant>, now: Instant) -> bool {
    last.is_none_or(|last| now.duration_since(last) >= GESTURE_FRAME)
}

pub(crate) fn playback_advance_during_gesture(
    gesturing: bool,
    shown_offset: u32,
    next_offset: u32,
) -> (u32, Option<u32>) {
    if gesturing {
        (shown_offset, Some(next_offset))
    } else {
        (next_offset, None)
    }
}

/// Next loop step over the full lookback list.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PlaybackStep {
    Advance(u32),
    Wait,
    Stay,
}

/// Advance onto the next ready offset. Wait while the next is still pending.
/// Skip permanently failed offsets (neither ready nor pending).
pub(crate) fn next_playback_step(
    full: &[u32],
    ready: &std::collections::HashSet<u32>,
    pending: &std::collections::HashSet<u32>,
    shown_offset: u32,
) -> PlaybackStep {
    if full.len() < 2 {
        return PlaybackStep::Stay;
    }
    let start = full
        .iter()
        .position(|offset| *offset == shown_offset)
        .unwrap_or(0);
    for step in 1..full.len() {
        let offset = full[(start + step) % full.len()];
        if ready.contains(&offset) {
            return PlaybackStep::Advance(offset);
        }
        if pending.contains(&offset) {
            return PlaybackStep::Wait;
        }
    }
    PlaybackStep::Stay
}

/// Zoom fallbacks only while gesturing or when the offset is fully covered.
#[must_use]
pub(crate) fn allow_radar_zoom_fallbacks(gesturing: bool, offset_fully_ready: bool) -> bool {
    gesturing || offset_fully_ready
}

/// First fully covered offset may become the shown frame; a partial paint must not.
#[must_use]
pub(crate) fn should_adopt_shown_offset(frames_ready: &[u32], offset_minutes: u32) -> bool {
    frames_ready.len() == 1 && frames_ready[0] == offset_minutes
}

/// Zero the wall-clock stall timer when playback is not actively ticking AdvanceRadar.
pub(crate) fn clear_playback_wait_clock(clock: &mut Option<Instant>) {
    *clock = None;
}

pub(crate) fn apply_toggle_play(
    playing: &mut bool,
    deferred_shown_offset: &mut Option<u32>,
    playback_wait_started: &mut Option<Instant>,
) {
    *playing = !*playing;
    if !*playing {
        *deferred_shown_offset = None;
        clear_playback_wait_clock(playback_wait_started);
    }
}

pub(crate) fn apply_frame_slider_scrub(
    playing: &mut bool,
    deferred_shown_offset: &mut Option<u32>,
    playback_wait_started: &mut Option<Instant>,
) {
    *playing = false;
    *deferred_shown_offset = None;
    clear_playback_wait_clock(playback_wait_started);
}

pub(crate) fn apply_motion_settings_playback(
    playing: &mut bool,
    playback_wait_started: &mut Option<Instant>,
    animations_enabled: bool,
) {
    *playing = playing_after_motion_change(*playing, Some(animations_enabled));
    if !*playing {
        clear_playback_wait_clock(playback_wait_started);
    }
}

pub(crate) fn apply_popup_dismissed(playback_wait_started: &mut Option<Instant>) {
    clear_playback_wait_clock(playback_wait_started);
}

pub(crate) fn apply_maptiler_key_draft(config: &mut Config, key_draft: &str) {
    config.maptiler_api_key = key_draft.trim().to_string();
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ApiKeySave {
    Unchanged,
    Saved,
}

pub(crate) fn apply_atmospore_key_draft(
    config: &mut Config,
    atmospore_key_draft: &str,
) -> ApiKeySave {
    let key = atmospore_key_draft.trim().to_string();
    if config.atmospore_api_key == key {
        ApiKeySave::Unchanged
    } else {
        config.atmospore_api_key = key;
        ApiKeySave::Saved
    }
}

pub(crate) fn apply_airnow_key_draft(config: &mut Config, airnow_key_draft: &str) -> ApiKeySave {
    let key = airnow_key_draft.trim().to_string();
    if config.airnow_api_key == key {
        ApiKeySave::Unchanged
    } else {
        config.airnow_api_key = key;
        ApiKeySave::Saved
    }
}

pub(crate) fn clear_api_key_draft(draft: &mut String) {
    draft.clear();
}

#[must_use]
pub(crate) fn maptiler_key_change_needs_reload(radar_opened: bool) -> bool {
    radar_opened
}

#[must_use]
pub(crate) fn advance_radar_tick_allowed(
    popup_open: bool,
    on_radar_tab: bool,
    playing: bool,
) -> bool {
    popup_open && on_radar_tab && playing
}

#[must_use]
pub(crate) fn lookback_clears_playback_wait(
    blocking_before: Option<u32>,
    newly_ready: &[u32],
) -> bool {
    blocking_before.is_some_and(|blocking| newly_ready.contains(&blocking))
}

#[must_use]
pub(crate) fn playback_waited_ms_at(started: Option<Instant>, now: Instant) -> u64 {
    started
        .map(|instant| now.saturating_duration_since(instant).as_millis() as u64)
        .unwrap_or(0)
}

/// First pending offset blocking advance from `shown_offset`, when the step is Wait.
#[must_use]
pub(crate) fn wait_blocking_pending_offset(
    full: &[u32],
    ready: &HashSet<u32>,
    pending: &HashSet<u32>,
    shown_offset: u32,
) -> Option<u32> {
    if next_playback_step(full, ready, pending, shown_offset) != PlaybackStep::Wait {
        return None;
    }
    if full.len() < 2 {
        return None;
    }
    let start = full
        .iter()
        .position(|offset| *offset == shown_offset)
        .unwrap_or(0);
    for step in 1..full.len() {
        let offset = full[(start + step) % full.len()];
        if ready.contains(&offset) {
            return None;
        }
        if pending.contains(&offset) {
            return Some(offset);
        }
    }
    None
}

/// After enough wall-clock wait time, return the pending offset that is blocking Play.
#[must_use]
pub(crate) fn stalled_pending_offset(
    full: &[u32],
    ready: &HashSet<u32>,
    pending: &HashSet<u32>,
    shown_offset: u32,
    waited_ms: u64,
    stall_ms: u64,
) -> Option<u32> {
    if waited_ms < stall_ms {
        return None;
    }
    wait_blocking_pending_offset(full, ready, pending, shown_offset)
}

/// One AdvanceRadar tick: stall skip, then wait-clock start/stop for the next step.
#[must_use]
pub(crate) fn playback_advance_tick(
    wait_started: &mut Option<Instant>,
    pending: &mut HashSet<u32>,
    now: Instant,
    full: &[u32],
    ready: &HashSet<u32>,
    shown_offset: u32,
    stall_ms: u64,
) -> PlaybackStep {
    let waited = playback_waited_ms_at(*wait_started, now);
    if let Some(stalled) =
        stalled_pending_offset(full, ready, pending, shown_offset, waited, stall_ms)
    {
        pending.remove(&stalled);
        *wait_started = None;
    }
    match next_playback_step(full, ready, pending, shown_offset) {
        PlaybackStep::Wait => {
            if wait_started.is_none() {
                *wait_started = Some(now);
            }
            PlaybackStep::Wait
        }
        PlaybackStep::Stay => {
            *wait_started = None;
            PlaybackStep::Stay
        }
        advance @ PlaybackStep::Advance(_) => {
            *wait_started = None;
            advance
        }
    }
}

/// Drop ready offsets that fail `is_ready`, re-queueing them into `pending`.
pub(crate) fn revalidate_ready_offsets(
    frames_ready: &mut Vec<u32>,
    pending_offsets: &mut Vec<u32>,
    is_ready: impl Fn(u32) -> bool,
) {
    let previous = frames_ready.clone();
    frames_ready.retain(|offset| is_ready(*offset));
    for offset in previous {
        if frames_ready.contains(&offset) {
            continue;
        }
        if !pending_offsets.contains(&offset) {
            pending_offsets.push(offset);
        }
    }
}

/// Tab the verification popup opens on: `COLDFRONT_VERIFY_TAB`, else Radar.
fn verify_tab_from_env() -> PopupTab {
    match std::env::var("COLDFRONT_VERIFY_TAB").as_deref() {
        Ok("current") => PopupTab::Current,
        Ok("hourly") => PopupTab::Hourly,
        Ok("forecast") => PopupTab::Forecast,
        Ok("alerts") => PopupTab::Alerts,
        Ok("air") => PopupTab::Air,
        Ok("settings") => PopupTab::Settings,
        _ => PopupTab::Radar,
    }
}

/// Live Wayland surface overrides for the popup. Leaves blur unset so libcosmic enables
/// compositor blur when COSMIC applet transparency is on (same as network/audio applets).
fn popup_live_settings() -> LiveSettings {
    LiveSettings::default()
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;
    use std::time::{Duration, Instant};

    use coldfront_core::{PLAYBACK_PENDING_STALL_MS, RadarSpeed, applet_radar_interval_ms};

    use coldfront_core::{AirDay, AirQuality, AirReading, PollenBand, PollenDay, PollenForecast};

    use super::{
        ApiKeySave, GESTURE_FRAME, MAP_SETTLE, PlaybackStep, PollenKey, PollenRequest, PollenState,
        advance_radar_tick_allowed, allow_radar_zoom_fallbacks, apply_air_failed,
        apply_air_now_ready, apply_air_ready, apply_airnow_key_draft, apply_atmospore_key_draft,
        apply_frame_slider_scrub, apply_maptiler_key_draft, apply_motion_settings_playback,
        apply_popup_dismissed, apply_toggle_play, cache_absorb_allowed, clear_api_key_draft,
        format_panel_temperature, lookback_clears_playback_wait, maptiler_key_change_needs_reload,
        merge_lookback_offsets, next_playback_step, playback_advance_during_gesture,
        playback_advance_tick, popup_live_settings, prefetch_absorb_allowed,
        relief_orbit_paint_due, revalidate_ready_offsets, should_adopt_shown_offset,
        stalled_pending_offset, wait_blocking_pending_offset,
    };
    use crate::config::Config;

    #[test]
    fn popup_live_settings_leaves_blur_unset() {
        assert_eq!(popup_live_settings().blur, None);
    }

    #[test]
    fn clear_maptiler_key_draft_empties_config_and_can_reload_map() {
        let mut config = Config {
            maptiler_api_key: "stored".into(),
            ..Config::default()
        };
        let mut draft = "typed".into();
        clear_api_key_draft(&mut draft);
        apply_maptiler_key_draft(&mut config, &draft);
        assert!(draft.is_empty());
        assert!(config.maptiler_api_key.is_empty());
        assert!(maptiler_key_change_needs_reload(true));
        assert!(!maptiler_key_change_needs_reload(false));
    }

    #[test]
    fn clear_atmospore_key_draft_empties_config_and_triggers_pollen_reload() {
        let mut config = Config {
            atmospore_api_key: "stored".into(),
            ..Config::default()
        };
        let mut draft = "typed".into();
        clear_api_key_draft(&mut draft);
        let save = apply_atmospore_key_draft(&mut config, &draft);
        assert_eq!(save, ApiKeySave::Saved);
        assert!(config.atmospore_api_key.is_empty());

        let again = apply_atmospore_key_draft(&mut config, &draft);
        assert_eq!(again, ApiKeySave::Unchanged);
    }

    #[test]
    fn clear_airnow_key_draft_empties_config_and_starts_reload() {
        let mut config = Config {
            airnow_api_key: "stored".into(),
            ..Config::default()
        };
        let mut draft = "typed".into();
        clear_api_key_draft(&mut draft);
        let save = apply_airnow_key_draft(&mut config, &draft);
        assert_eq!(save, ApiKeySave::Saved);
        assert!(config.airnow_api_key.is_empty());

        let again = apply_airnow_key_draft(&mut config, &draft);
        assert_eq!(again, ApiKeySave::Unchanged);
    }

    #[test]
    fn panel_temperature_includes_unit() {
        assert_eq!(format_panel_temperature(11.666_666_666_7, true), "53°F");
        assert_eq!(format_panel_temperature(12.4, false), "12°C");
        assert_eq!(format_panel_temperature(-1.5, false), "-2°C");
    }

    #[test]
    fn gesture_pan_waits_for_settle_before_recompose() {
        assert_eq!(MAP_SETTLE, Duration::from_millis(50));
    }

    #[test]
    fn stale_cache_epoch_is_not_absorbed() {
        assert!(cache_absorb_allowed(2, 2));
        assert!(!cache_absorb_allowed(1, 2));
    }

    #[test]
    fn relief_orbit_repaints_at_most_each_gesture_frame() {
        let now = Instant::now();
        assert!(relief_orbit_paint_due(None, now));
        assert!(!relief_orbit_paint_due(Some(now), now + GESTURE_FRAME / 2));
        assert!(relief_orbit_paint_due(Some(now), now + GESTURE_FRAME));
    }

    #[test]
    fn prefetch_ignores_stale_generation() {
        assert!(prefetch_absorb_allowed(2, 2));
        assert!(!prefetch_absorb_allowed(1, 2));
    }

    #[test]
    fn playback_defers_offset_while_gesturing() {
        let (shown, deferred) = playback_advance_during_gesture(true, 50, 40);
        assert_eq!(shown, 50);
        assert_eq!(deferred, Some(40));
        let (shown, deferred) = playback_advance_during_gesture(false, 50, 40);
        assert_eq!(shown, 40);
        assert_eq!(deferred, None);
    }

    #[test]
    fn radar_interval_scales_with_speed() {
        assert_eq!(applet_radar_interval_ms(RadarSpeed::X1), 800);
        assert_eq!(applet_radar_interval_ms(RadarSpeed::X2), 400);
        assert_eq!(applet_radar_interval_ms(RadarSpeed::X4), 200);
    }

    #[test]
    fn lookback_grow_queues_missing_behind_pending() {
        let allowed = [120, 110, 100, 90, 80, 70, 60, 50, 40, 30, 20, 10, 0];
        let pending = vec![10, 20, 30, 40, 50];
        let ready = vec![0];
        let (next_pending, next_ready, shown) =
            merge_lookback_offsets(&allowed, &pending, &ready, 0);
        assert_eq!(shown, 0);
        assert_eq!(next_ready, vec![0]);
        assert_eq!(next_pending.last().copied(), Some(50));
        assert!(next_pending.starts_with(&[120, 110, 100, 90, 80, 70, 60]));
        assert!(!next_pending.contains(&0));
    }

    #[test]
    fn lookback_shrink_drops_outside_offsets() {
        let allowed = [50, 40, 30, 20, 10, 0];
        let pending = vec![120, 60, 10];
        let ready = vec![0, 50, 180];
        let (next_pending, next_ready, shown) =
            merge_lookback_offsets(&allowed, &pending, &ready, 180);
        assert_eq!(shown, 0);
        assert_eq!(next_ready, vec![0, 50]);
        assert!(!next_pending.contains(&120));
        assert!(!next_pending.contains(&60));
        assert!(!next_pending.contains(&180));
        assert!(!next_pending.contains(&0));
    }

    #[test]
    fn playback_waits_on_pending_next_offset() {
        let full = [50, 40, 30, 20, 10, 0];
        let ready = std::collections::HashSet::from([0, 50]);
        let pending = std::collections::HashSet::from([40]);
        assert_eq!(
            next_playback_step(&full, &ready, &pending, 50),
            PlaybackStep::Wait
        );
    }

    #[test]
    fn playback_skips_failed_offset_to_next_ready() {
        let full = [50, 40, 30, 20, 10, 0];
        let ready = std::collections::HashSet::from([0, 50, 30]);
        let pending = std::collections::HashSet::new();
        assert_eq!(
            next_playback_step(&full, &ready, &pending, 50),
            PlaybackStep::Advance(30)
        );
    }

    #[test]
    fn playback_advances_when_next_is_ready() {
        let full = [50, 40, 30, 20, 10, 0];
        let ready = std::collections::HashSet::from([0, 50, 40]);
        let pending = std::collections::HashSet::new();
        assert_eq!(
            next_playback_step(&full, &ready, &pending, 50),
            PlaybackStep::Advance(40)
        );
    }

    #[test]
    fn partial_paint_does_not_become_shown_offset() {
        // frames_ready still holds a prior offset; partial tiles on 40 must not jump shown.
        assert!(!should_adopt_shown_offset(&[0], 40));
        assert!(!should_adopt_shown_offset(&[], 40));
        assert!(should_adopt_shown_offset(&[40], 40));
    }

    #[test]
    fn camera_move_requeues_stale_ready_offsets() {
        let mut ready = vec![0, 50];
        let mut pending = vec![40];
        revalidate_ready_offsets(&mut ready, &mut pending, |offset| offset == 0);
        assert_eq!(ready, vec![0]);
        assert!(pending.contains(&50));
        assert!(pending.contains(&40));
    }

    #[test]
    fn never_arriving_tile_does_not_freeze_play() {
        let full = [50, 40, 30, 0];
        let ready = std::collections::HashSet::from([0, 50, 30]);
        let pending = std::collections::HashSet::from([40]);
        let stall_ms = u64::from(PLAYBACK_PENDING_STALL_MS);
        assert_eq!(
            stalled_pending_offset(&full, &ready, &pending, 50, 0, stall_ms),
            None
        );
        assert_eq!(
            stalled_pending_offset(&full, &ready, &pending, 50, stall_ms, stall_ms),
            Some(40)
        );
        let mut pending = pending;
        pending.remove(&40);
        assert_eq!(
            next_playback_step(&full, &ready, &pending, 50),
            PlaybackStep::Advance(30)
        );
    }

    #[test]
    fn wait_blocking_pending_offset_matches_stall_target() {
        let full = [50, 40, 30, 0];
        let ready = HashSet::from([0, 50, 30]);
        let pending = HashSet::from([40]);
        assert_eq!(
            wait_blocking_pending_offset(&full, &ready, &pending, 50),
            Some(40)
        );
        assert_eq!(
            stalled_pending_offset(
                &full,
                &ready,
                &pending,
                50,
                u64::from(PLAYBACK_PENDING_STALL_MS),
                u64::from(PLAYBACK_PENDING_STALL_MS),
            ),
            Some(40)
        );
    }

    #[test]
    fn toggle_play_pause_clears_wait_clock_and_resume_does_not_stall_skip() {
        let full = [50, 40, 30, 0];
        let ready = HashSet::from([0, 50, 30]);
        let mut pending = HashSet::from([40]);
        let stall_ms = u64::from(PLAYBACK_PENDING_STALL_MS);
        let t0 = Instant::now();
        let t_stall = t0 + Duration::from_millis(stall_ms);
        let mut playing = true;
        let mut deferred = None;
        let mut wait_started = Some(t0);
        assert_eq!(
            playback_advance_tick(
                &mut wait_started,
                &mut pending,
                t_stall,
                &full,
                &ready,
                50,
                stall_ms,
            ),
            PlaybackStep::Advance(30)
        );
        pending.insert(40);
        wait_started = Some(t0);
        apply_toggle_play(&mut playing, &mut deferred, &mut wait_started);
        assert!(!playing);
        assert!(wait_started.is_none());
        let t_after_pause = t_stall + Duration::from_secs(60);
        playing = !playing;
        assert!(playing);
        assert_eq!(
            playback_advance_tick(
                &mut wait_started,
                &mut pending,
                t_after_pause,
                &full,
                &ready,
                50,
                stall_ms,
            ),
            PlaybackStep::Wait
        );
        assert!(wait_started.is_some());
    }

    #[test]
    fn frame_slider_scrub_clears_wait_clock() {
        let t0 = Instant::now();
        let mut playing = true;
        let mut deferred = Some(40);
        let mut wait_started = Some(t0);
        apply_frame_slider_scrub(&mut playing, &mut deferred, &mut wait_started);
        assert!(!playing);
        assert!(deferred.is_none());
        assert!(wait_started.is_none());
    }

    #[test]
    fn reduced_motion_pause_clears_wait_clock() {
        let mut playing = true;
        let mut wait_started = Some(Instant::now());
        apply_motion_settings_playback(&mut playing, &mut wait_started, false);
        assert!(!playing);
        assert!(wait_started.is_none());
    }

    #[test]
    fn popup_dismissed_clears_wait_clock() {
        let mut wait_started = Some(Instant::now());
        apply_popup_dismissed(&mut wait_started);
        assert!(wait_started.is_none());
    }

    #[test]
    fn advance_radar_tick_ignored_without_popup_radar_and_play() {
        assert!(!advance_radar_tick_allowed(false, true, true));
        assert!(!advance_radar_tick_allowed(true, false, true));
        assert!(!advance_radar_tick_allowed(true, true, false));
        assert!(advance_radar_tick_allowed(true, true, true));
    }

    #[test]
    fn playback_advance_tick_stalls_after_uninterrupted_budget() {
        let full = [50, 40, 30, 0];
        let ready = HashSet::from([0, 50, 30]);
        let pending_seed = HashSet::from([40]);
        let stall_ms = u64::from(PLAYBACK_PENDING_STALL_MS);
        let t0 = Instant::now();
        for speed in [RadarSpeed::X1, RadarSpeed::X2, RadarSpeed::X4] {
            let interval = Duration::from_millis(u64::from(applet_radar_interval_ms(speed)));
            let mut wait_started: Option<Instant> = None;
            let mut pending = pending_seed.clone();
            assert_eq!(
                playback_advance_tick(
                    &mut wait_started,
                    &mut pending,
                    t0,
                    &full,
                    &ready,
                    50,
                    stall_ms,
                ),
                PlaybackStep::Wait,
                "speed {speed:?} first tick"
            );
            let before_stall = t0 + Duration::from_millis(stall_ms - 1);
            assert_eq!(
                playback_advance_tick(
                    &mut wait_started,
                    &mut pending,
                    before_stall,
                    &full,
                    &ready,
                    50,
                    stall_ms,
                ),
                PlaybackStep::Wait,
                "speed {speed:?} before stall"
            );
            let at_stall = t0 + Duration::from_millis(stall_ms);
            assert_eq!(
                playback_advance_tick(
                    &mut wait_started,
                    &mut pending,
                    at_stall,
                    &full,
                    &ready,
                    50,
                    stall_ms,
                ),
                PlaybackStep::Advance(30),
                "speed {speed:?} at stall"
            );
            pending.insert(40);
            wait_started = Some(t0);
            let late = t0 + Duration::from_millis(stall_ms + interval.as_millis() as u64 - 1);
            assert_eq!(
                playback_advance_tick(
                    &mut wait_started,
                    &mut pending,
                    late,
                    &full,
                    &ready,
                    50,
                    stall_ms,
                ),
                PlaybackStep::Advance(30),
                "speed {speed:?} late tick"
            );
        }
    }

    #[test]
    fn lookback_clears_wait_only_when_blocking_offset_arrives() {
        let full = [50, 40, 30, 0];
        let ready = HashSet::from([0, 50]);
        let pending = HashSet::from([40, 30]);
        let blocking =
            wait_blocking_pending_offset(&full, &ready, &pending, 50).expect("blocked on 40");
        assert_eq!(blocking, 40);
        assert!(!lookback_clears_playback_wait(Some(blocking), &[30]));
        assert!(lookback_clears_playback_wait(Some(blocking), &[40]));
        assert!(lookback_clears_playback_wait(Some(blocking), &[30, 40]));
    }

    #[test]
    fn playback_stall_is_wall_clock_at_each_speed() {
        let full = [50, 40, 30, 0];
        let ready = std::collections::HashSet::from([0, 50, 30]);
        let pending = std::collections::HashSet::from([40]);
        let stall_ms = u64::from(PLAYBACK_PENDING_STALL_MS);
        for speed in [RadarSpeed::X1, RadarSpeed::X2, RadarSpeed::X4] {
            let interval = u64::from(applet_radar_interval_ms(speed));
            let old_tick_stall_ms = 16 * u64::from(applet_radar_interval_ms(RadarSpeed::X4));
            assert!(
                old_tick_stall_ms < stall_ms,
                "4× tick stall ({old_tick_stall_ms} ms) must stay below wall-clock stall"
            );
            assert_eq!(
                stalled_pending_offset(&full, &ready, &pending, 50, stall_ms - 1, stall_ms),
                None,
                "speed {speed:?}"
            );
            assert_eq!(
                stalled_pending_offset(&full, &ready, &pending, 50, stall_ms, stall_ms),
                Some(40),
                "speed {speed:?}"
            );
            assert_eq!(
                stalled_pending_offset(
                    &full,
                    &ready,
                    &pending,
                    50,
                    stall_ms + interval - 1,
                    stall_ms
                ),
                Some(40),
                "speed {speed:?}"
            );
        }
    }

    #[test]
    fn settled_pending_offset_disallows_zoom_fallbacks() {
        assert!(allow_radar_zoom_fallbacks(true, false));
        assert!(allow_radar_zoom_fallbacks(false, true));
        assert!(!allow_radar_zoom_fallbacks(false, false));
    }

    #[test]
    fn missed_lookback_offset_stays_pending_for_retry() {
        // LookbackBatch only finish_pending on newly_ready; misses remain queued.
        let attempted = [120, 110, 100];
        let newly_ready = [120u32];
        let mut pending = attempted.to_vec();
        for offset in &newly_ready {
            pending.retain(|item| item != offset);
        }
        assert!(!pending.contains(&120));
        assert!(pending.contains(&110));
        assert!(pending.contains(&100));
    }

    fn sample_air() -> AirQuality {
        AirQuality {
            current: Some(AirReading {
                time: "2026-12-05T21:00".into(),
                us_aqi: Some(38.0),
                components: [Some(38.0), None, None, None, None, None],
            }),
            hourly: Vec::new(),
            daily: vec![AirDay {
                date: "2026-12-05".into(),
                max_aqi: Some(41),
            }],
        }
    }

    #[test]
    fn air_ready_ignores_stale_generation() {
        let mut air = None;
        let mut unavailable = false;
        assert!(!apply_air_ready(
            1,
            2,
            &mut air,
            &mut unavailable,
            sample_air()
        ));
        assert!(air.is_none());
    }

    #[test]
    fn air_failed_keeps_existing_reading() {
        let mut air = Some(sample_air());
        let mut unavailable = false;
        assert!(apply_air_failed(2, 2, &mut air, &mut unavailable));
        assert!(unavailable);
        assert!(air.is_some());
    }

    fn sample_pollen() -> PollenForecast {
        PollenForecast {
            generated_at: None,
            days: vec![PollenDay {
                date: "2026-12-05".into(),
                overall: Some(PollenBand::Moderate),
                readings: Vec::new(),
                species: Vec::new(),
            }],
        }
    }

    fn sample_pollen_key(day: &str) -> PollenKey {
        PollenKey {
            latitude: 45.07,
            longitude: -92.94,
            day: day.into(),
        }
    }

    #[test]
    fn pollen_ready_ignores_stale_generation() {
        let mut pollen = PollenState::default();
        let generation = pollen.begin(sample_pollen_key("2026-12-05"));
        assert!(!pollen.apply_ready(generation.wrapping_sub(1), sample_pollen()));
        assert!(pollen.forecast.is_none());
        assert_eq!(pollen.request, PollenRequest::Loading);
    }

    #[test]
    fn pollen_ready_stores_the_request_slot() {
        let mut pollen = PollenState::default();
        let key = sample_pollen_key("2026-12-05");
        let generation = pollen.begin(key.clone());
        assert!(pollen.apply_ready(generation, sample_pollen()));
        assert_eq!(pollen.request, PollenRequest::Idle);
        assert!(pollen.has_loaded(&key));
        assert_eq!(pollen.forecast.unwrap().days[0].date, "2026-12-05");
    }

    #[test]
    fn pollen_failure_keeps_loaded_forecast() {
        let mut pollen = PollenState::default();
        let first = sample_pollen_key("2026-12-05");
        let generation = pollen.begin(first.clone());
        assert!(pollen.apply_ready(generation, sample_pollen()));
        let next = sample_pollen_key("2026-12-06");
        let generation = pollen.begin(next.clone());
        assert!(pollen.apply_failed(generation, false));
        assert_eq!(pollen.request, PollenRequest::Error);
        assert!(pollen.forecast.is_some());
        // No slot is cached after an error, so the next weather refresh retries.
        assert!(!pollen.has_loaded(&first));
        assert!(!pollen.has_loaded(&next));
    }

    #[test]
    fn cold_quota_blocks_retries_for_the_slot() {
        let mut pollen = PollenState::default();
        let key = sample_pollen_key("2026-12-05");
        let generation = pollen.begin(key.clone());
        assert!(pollen.apply_failed(generation, true));
        assert_eq!(pollen.request, PollenRequest::Quota);
        assert!(pollen.forecast.is_none());
        assert!(pollen.has_loaded(&key));
    }

    #[test]
    fn pollen_failure_ignores_stale_generation() {
        let mut pollen = PollenState::default();
        let generation = pollen.begin(sample_pollen_key("2026-12-05"));
        assert!(!pollen.apply_failed(generation.wrapping_sub(1), false));
        assert_eq!(pollen.request, PollenRequest::Loading);
    }

    #[test]
    fn cached_success_fills_the_slot_without_a_request() {
        let mut pollen = PollenState::default();
        let key = sample_pollen_key("2026-12-13");
        pollen.adopt_cached(key.clone(), sample_pollen());
        assert_eq!(pollen.request, PollenRequest::Idle);
        assert!(pollen.has_loaded(&key));
        assert!(pollen.forecast.is_some());
    }

    #[test]
    fn reset_keeps_the_startup_cache_check() {
        let mut pollen = PollenState {
            cache_checked: true,
            ..PollenState::default()
        };
        pollen.reset();
        assert!(pollen.cache_checked);
    }

    #[test]
    fn pollen_reset_clears_the_forecast_and_slot() {
        let mut pollen = PollenState::default();
        let key = sample_pollen_key("2026-12-05");
        let generation = pollen.begin(key.clone());
        assert!(pollen.apply_ready(generation, sample_pollen()));
        pollen.reset();
        assert!(pollen.forecast.is_none());
        assert!(!pollen.has_loaded(&key));
        assert_eq!(pollen.request, PollenRequest::Idle);
    }

    #[test]
    fn air_ready_replaces_cleared_place_reading() {
        let mut air = None;
        let mut unavailable = true;
        assert!(apply_air_ready(
            2,
            2,
            &mut air,
            &mut unavailable,
            sample_air()
        ));
        assert!(!unavailable);
        assert_eq!(air.as_ref().unwrap().daily[0].max_aqi, Some(41));
    }

    fn sample_air_now() -> coldfront_core::AirNowCurrent {
        coldfront_core::AirNowCurrent {
            reading: AirReading {
                time: "2026-03-06T14:00".into(),
                us_aqi: Some(42.0),
                components: [Some(42.0), Some(31.0), None, None, None, None],
            },
            reporting_area: Some("Minneapolis-St. Paul".into()),
            observed_label: Some("2026-03-06 14:00 CST".into()),
        }
    }

    #[test]
    fn air_now_ready_ignores_stale_generation_and_replaces_reading() {
        let mut air_now = None;
        assert!(!apply_air_now_ready(
            1,
            2,
            &mut air_now,
            Some(sample_air_now())
        ));
        assert!(air_now.is_none());
        assert!(apply_air_now_ready(
            2,
            2,
            &mut air_now,
            Some(sample_air_now())
        ));
        assert_eq!(
            air_now.unwrap().reporting_area.as_deref(),
            Some("Minneapolis-St. Paul")
        );
    }
}
