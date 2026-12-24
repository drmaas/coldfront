// SPDX-License-Identifier: GPL-3.0-only

//! Popup and panel widgets for the Coldfront applet.

use std::borrow::Cow;

use cosmic::iced::core::text::EllipsizeHeightLimit;
use cosmic::iced::mouse;
use cosmic::iced::widget::canvas::{self, Geometry};
use cosmic::iced::widget::image::FilterMethod;
use cosmic::iced::widget::scrollable::{Direction as ScrollDir, Scrollbar};
use cosmic::iced::widget::text::Ellipsize;
use cosmic::iced::{Alignment, Color, Length, Point, Rectangle, Renderer, Size, Vector};
use cosmic::prelude::*;
use cosmic::widget;
use cosmic::widget::svg;

use coldfront_core::{
    AirNowCurrent, AirPollenConnector, AirPollenOutlookAir, AqiCategory, Day, Forecast, POLLUTANTS,
    Place, PollenBand, PollenDay, PollenForecast, PollenSpecies, SnapshotTransform,
    air_pollen_outlook_parts, alert_start_time, aqi_category, aqi_oneliner, chart_points,
    current_display_condition, day_header_label, day_label, day_list_label,
    daytime_display_condition, daytime_summary, daytime_wind_direction_degrees,
    display_icon_for_condition, display_temperature, dominant_pollutant, format_air_caption,
    format_alert_time, format_as_of, format_clock_time, format_geocode_label,
    format_hour_wind_strip, format_pollen_grains, format_precip_amount_mm, format_wind_readout,
    hour_display_condition, hour_label, next_hours, nighttime_summary, pollen_species_has_signal,
    range_placement, round_aqi, wind_vane_rotation_degrees,
};

use crate::app::{AppModel, KeySource, Message, PollenRequest, PopupTab, RadarMode};
use crate::fl;
use crate::stage::{DrawTile, StagePlan};

const HOUR_COLUMN: f32 = 64.0;
const CHART_HEIGHT: f32 = 56.0;
const CHART_PAD: f32 = 6.0;
/// Hourly temperature marker thickness on the strip.
const MARKER_HEIGHT: f32 = 3.0;
const RANGE_BAR_HEIGHT: f32 = 10.0;
const RANGE_BAR_THICKNESS: f32 = 6.0;
const FORECAST_CONDITION_LINE_HEIGHT: f32 = 17.0;
const FORECAST_ROW_DAY_COL: f32 = 50.0;
const FORECAST_ROW_ICON_COL: f32 = 20.0;
const FORECAST_ROW_POP_COL: f32 = 31.0;
/// Fits 12px `15 WNW` after the 10px vane plus the widest column gap (`space_xxxs` on Spacious).
const FORECAST_ROW_WIND_COL: f32 = 67.0;
const FORECAST_ROW_LOW_TEMP_COL: f32 = 26.0;
const FORECAST_ROW_HIGH_TEMP_COL: f32 = 31.0;
const MIN_FORECAST_RANGE_BAR_WIDTH: f32 = 12.0;
/// Matches `Scrollbar::new().width(8)` on the forecast tab scroller.
const FORECAST_TAB_SCROLLBAR_SCROLLER_WIDTH: f32 = 8.0;
const FORECAST_ROW_COLUMN_GAP_COUNT: f32 = 7.0;
const HOUR_WIND_ROW_HEIGHT: f32 = 14.0;
/// The horizontal scrollbar paints over the strip's last row, so keep an empty
/// band under the hour labels for it to sit on.
const HOUR_SCROLLBAR_BAND: f32 = 12.0;
/// Match web `.zoom-controls` 32px buttons.
const MAP_CONTROL_SIZE: f32 = 32.0;
/// Match the pale radar fill `#d5e3ec` that the web canvas uses in light mode.
const RADAR_STAGE: Color = Color::from_rgb(213.0 / 255.0, 227.0 / 255.0, 236.0 / 255.0);

fn forecast_row_fixed_columns_without_condition() -> f32 {
    FORECAST_ROW_DAY_COL
        + FORECAST_ROW_ICON_COL
        + FORECAST_ROW_POP_COL
        + FORECAST_ROW_WIND_COL
        + FORECAST_ROW_LOW_TEMP_COL
        + FORECAST_ROW_HIGH_TEMP_COL
}

fn forecast_tab_scrollbar_reserve(space_xxs: f32) -> f32 {
    FORECAST_TAB_SCROLLBAR_SCROLLER_WIDTH + space_xxs
}

fn forecast_tab_scroll_content_width(popup_width: f32, popup_pad_x: f32, space_xxs: f32) -> f32 {
    popup_width - popup_pad_x * 2.0 - forecast_tab_scrollbar_reserve(space_xxs)
}

/// Space for the condition caption after fixed columns and a minimum range track.
fn forecast_condition_column_width(content_width: f32, space_xxxs: f32, button_pad_x: f32) -> f32 {
    let reserved = forecast_row_fixed_columns_without_condition()
        + FORECAST_ROW_COLUMN_GAP_COUNT * space_xxxs
        + button_pad_x * 2.0
        + MIN_FORECAST_RANGE_BAR_WIDTH;
    (content_width - reserved).max(0.0)
}

/// Panel temperature type role by panel size tier (matches Tempest).
fn panel_text(size: cosmic::applet::Size, label: String) -> Element<'static, Message> {
    use cosmic::applet::Size;
    use cosmic::applet::cosmic_panel_config::PanelSize;
    match size {
        Size::PanelSize(p) => match p {
            PanelSize::XL => widget::text::title1(label).into(),
            PanelSize::L => widget::text::title2(label).into(),
            PanelSize::M => widget::text::title3(label).into(),
            _ => widget::text::heading(label).into(),
        },
        _ => widget::text::heading(label).into(),
    }
}

pub fn panel(app: &AppModel) -> Element<'_, Message> {
    let is_horizontal = app.core.applet.is_horizontal();
    let suggested_size = app.core.applet.suggested_size(true);
    let applet_padding = app.core.applet.suggested_padding(true);
    let icon_size = suggested_size.0.max(12);

    let mut children: Vec<Element<'_, Message>> = Vec::new();
    if !app.alerts.is_empty() {
        children.push(
            widget::icon::from_name("dialog-warning-symbolic")
                .symbolic(true)
                .size(icon_size)
                .into(),
        );
    }
    children.push(
        widget::icon::from_name(app.panel_icon())
            .symbolic(true)
            .size(icon_size)
            .into(),
    );
    if let Some(temp) = app.panel_temperature() {
        children.push(panel_text(app.core.applet.size.clone(), temp));
    }

    let readout: Element<'_, Message> = if is_horizontal {
        widget::Row::with_children(children)
            .align_y(Alignment::Center)
            .spacing(applet_padding.1)
            .into()
    } else {
        widget::Column::with_children(children)
            .align_x(Alignment::Center)
            .spacing(applet_padding.1)
            .into()
    };

    let (horizontal_padding, vertical_padding) = if is_horizontal {
        (applet_padding.0, applet_padding.1)
    } else {
        (applet_padding.1, applet_padding.0)
    };
    let button = widget::button::custom(readout)
        .class(cosmic::theme::Button::AppletIcon)
        .padding([vertical_padding, horizontal_padding])
        .on_press(Message::TogglePopup);
    // Stable autosize id lets the panel grow past the icon slot so the
    // temperature stays visible. A fresh id each frame keeps the square.
    app.core
        .applet
        .autosize_window(app.core.applet.applet_tooltip(
            button,
            app.tooltip(),
            app.popup.is_some(),
            Message::Surface,
            app.core.main_window_id(),
        ))
        .into()
}

pub fn popup(app: &AppModel) -> Element<'_, Message> {
    let spacing = cosmic::theme::spacing();
    let mut column = widget::Column::new().spacing(spacing.space_xs);

    column = column.push(header(app));
    column = column.push(widget::divider::horizontal::default());

    let tab_control = widget::tab_bar::horizontal(&app.tab_model)
        .button_alignment(Alignment::Center)
        .on_activate(Message::TabActivated);
    column = column.push(cosmic::applet::padded_control(tab_control));

    let tab_body: Element<'_, Message> = match app.active_tab {
        PopupTab::Current => current_tab(app),
        PopupTab::Radar => radar_tab(app),
        PopupTab::Hourly => hourly_tab(app),
        PopupTab::Forecast => forecast_tab(app),
        PopupTab::Alerts => alerts_tab(app),
        PopupTab::Air => air_tab(app),
        PopupTab::Settings => settings_tab(app),
    };

    // Embed the scrollbar so it keeps layout space. The default overlay scroller
    // paints on top of full-width controls and clips their right edge.
    let tab_body: Element<'_, Message> = if app.active_tab == PopupTab::Radar {
        tab_body
    } else {
        widget::scrollable(tab_body)
            .id(cosmic::iced::widget::Id::new("tab-body"))
            .direction(ScrollDir::Vertical(
                Scrollbar::new()
                    .width(8)
                    .scroller_width(8)
                    .padding(8)
                    .spacing(spacing.space_xxs),
            ))
            .height(Length::Fill)
            .width(Length::Fill)
            .into()
    };

    column = column.push(
        widget::container(tab_body)
            .width(Length::Fill)
            .height(Length::Fill)
            .style(popup_shell_container_style),
    );

    let body = widget::container(column)
        .padding([
            spacing.space_xs,
            spacing.space_l,
            spacing.space_l,
            spacing.space_l,
        ])
        .width(Length::Fixed(app.popup_width()))
        .height(Length::Fixed(app.popup_height()))
        .style(popup_shell_container_style);

    app.core
        .applet
        .popup_container(body)
        .limits(app.popup_container_limits())
        .into()
}

/// Popup column/shell containers: no background (`popup_container` paints the panel).
pub(crate) fn popup_shell_container_style(
    _theme: &cosmic::Theme,
) -> cosmic::widget::container::Style {
    cosmic::widget::container::Style {
        background: None,
        ..Default::default()
    }
}

/// Small rounded plate for on-map chips (clock, hint) and the zoom controls.
fn chip_style(theme: &cosmic::Theme) -> cosmic::widget::container::Style {
    let cosmic = theme.cosmic();
    let mut style = popup_plate_fill(theme);
    style.border = cosmic::iced::Border {
        width: 1.0,
        radius: cosmic.corner_radii.radius_s.into(),
        color: style.border.color,
    };
    style
}

/// Fill for on-map chips, the radar timeline bar, and forecast day-detail cards.
pub(crate) fn popup_plate_fill(theme: &cosmic::Theme) -> cosmic::widget::container::Style {
    let cosmic = theme.cosmic();
    let surface = cosmic.background(theme.transparent);
    cosmic::widget::container::Style {
        text_color: Some(surface.on.into()),
        background: Some(Color::from(surface.base).into()),
        border: cosmic::iced::Border {
            radius: cosmic.corner_radii.radius_m.into(),
            width: 1.0,
            color: surface.divider.into(),
        },
        shadow: cosmic::iced::Shadow::default(),
        icon_color: Some(surface.on.into()),
        snap: true,
    }
}

/// City plus state abbreviation, matching the web place line and settings draft.
fn place_title(place: &Place) -> String {
    let state = if !place.state_abbreviation.is_empty() {
        place.state_abbreviation.as_str()
    } else {
        place.state.as_str()
    };
    if place.city.is_empty() {
        return state.to_string();
    }
    if state.is_empty() {
        return place.city.clone();
    }
    format!("{}, {}", place.city, state)
}

/// Secondary text mixed into the surface so it mutes in both palettes.
fn muted_text_color(theme: &cosmic::Theme) -> Color {
    let surface = theme.cosmic().background(false);
    let base = Color::from(surface.base);
    let on = Color::from(surface.on);
    let toward_base = 0.45;
    Color {
        r: on.r + (base.r - on.r) * toward_base,
        g: on.g + (base.g - on.g) * toward_base,
        b: on.b + (base.b - on.b) * toward_base,
        a: 1.0,
    }
}

/// Theme component fill for range tracks and selected rows.
fn component_fill(theme: &cosmic::Theme) -> Color {
    Color::from(theme.cosmic().background(false).component.base)
}

fn accent_fill(theme: &cosmic::Theme) -> Color {
    Color::from(theme.cosmic().accent_color())
}

/// Stage behind missing map tiles. Follows the appearance instead of the web's
/// pale fill, so a dark desktop gets a dark map.
fn stage_fill(theme: &cosmic::Theme) -> Color {
    if theme.cosmic().is_dark {
        component_fill(theme)
    } else {
        RADAR_STAGE
    }
}

fn header(app: &AppModel) -> Element<'_, Message> {
    let spacing = cosmic::theme::spacing();
    let title = match &app.place {
        Some(place) => place_title(place),
        None => fl!("app-title"),
    };

    let mut meta = widget::Row::new()
        .spacing(spacing.space_xxs)
        .align_y(Alignment::Center);
    if let Some(forecast) = &app.forecast {
        meta = meta.push(widget::text::caption(fl!(
            "as-of",
            time = format_as_of(&forecast.current.time)
        )));
        if app.refresh_failed {
            meta = meta
                .push(widget::text::caption(fl!("refresh-failed")))
                .push(
                    widget::icon::from_name("dialog-warning-symbolic")
                        .size(12)
                        .symbolic(true),
                );
        }
    }

    let refresh_enabled = app.config.has_weather_location() && !app.weather_loading;
    let refresh_btn = widget::tooltip::tooltip(
        widget::button::icon(widget::icon::from_name("view-refresh-symbolic"))
            .on_press_maybe(refresh_enabled.then_some(Message::RefreshWeather))
            .padding(spacing.space_xs),
        widget::text::body(fl!("tooltip-refresh")),
        widget::tooltip::Position::Bottom,
    )
    .gap(spacing.space_xxxs);

    let air_btn = widget::tooltip::tooltip(
        widget::button::icon(widget::icon::from_name("applications-science-symbolic"))
            .on_press(Message::SelectTab(PopupTab::Air))
            .padding(spacing.space_xs),
        widget::text::body(fl!("tooltip-air")),
        widget::tooltip::Position::Bottom,
    )
    .gap(spacing.space_xxxs);

    let alerts_btn = widget::tooltip::tooltip(
        widget::button::icon(widget::icon::from_name(if app.alerts.is_empty() {
            "weather-clear-symbolic"
        } else {
            "dialog-warning-symbolic"
        }))
        .on_press(Message::SelectTab(PopupTab::Alerts))
        .padding(spacing.space_xs),
        widget::text::body(fl!("tooltip-alerts")),
        widget::tooltip::Position::Bottom,
    )
    .gap(spacing.space_xxxs);

    let settings_btn = widget::tooltip::tooltip(
        widget::button::icon(widget::icon::from_name("emblem-system-symbolic"))
            .on_press(Message::SelectTab(PopupTab::Settings))
            .padding(spacing.space_xs),
        widget::text::body(fl!("tooltip-settings")),
        widget::tooltip::Position::Bottom,
    )
    .gap(spacing.space_xxxs);

    let actions = widget::Row::new()
        .spacing(spacing.space_xxs)
        .push(refresh_btn)
        .push(air_btn)
        .push(alerts_btn)
        .push(settings_btn);

    widget::Column::new()
        .spacing(spacing.space_xxs)
        .push(
            widget::Row::new()
                .align_y(Alignment::Center)
                .push(widget::text::title4(title).width(Length::Fill))
                .push(actions),
        )
        .push(meta)
        .into()
}

fn current_tab(app: &AppModel) -> Element<'_, Message> {
    let spacing = cosmic::theme::spacing();
    let mut col = widget::Column::new().spacing(spacing.space_s);

    if let Some(error) = &app.map_error
        && app.forecast.is_none()
    {
        return widget::Column::new()
            .spacing(spacing.space_xs)
            .push(widget::text::title4(fl!("enter-zip")))
            .push(widget::text::body(error.clone()))
            .push(zip_row(app))
            .into();
    }

    if app.forecast.is_none() {
        if app.weather_loading {
            return widget::container(
                widget::Column::new()
                    .spacing(spacing.space_xs)
                    .align_x(Alignment::Center)
                    .push(widget::text::title4(fl!("loading"))),
            )
            .width(Length::Fill)
            .center_x(Length::Fill)
            .into();
        }
        return widget::Column::new()
            .spacing(spacing.space_xs)
            .push(widget::text::body(fl!("enter-zip")))
            .push(zip_row(app))
            .into();
    }

    let forecast = app.forecast.as_ref().unwrap();
    let info = current_display_condition(forecast);
    let temp = display_temperature(forecast.current.temperature_c, app.config.fahrenheit);
    let high_low = forecast.daily.first().map(|day| {
        let high = display_temperature(day.temp_max_c, app.config.fahrenheit);
        let low = display_temperature(day.temp_min_c, app.config.fahrenheit);
        format!("{high}° / {low}°")
    });

    col = col.push(
        widget::Row::new()
            .spacing(spacing.space_s)
            .align_y(Alignment::Center)
            .push(weather_icon(
                display_icon_for_condition(info, forecast.current.is_day),
                56.0,
            ))
            .push(widget::text::title1(format!(
                "{temp}°{}",
                app.unit_suffix()
            )))
            .push(widget::text::body(info.label).width(Length::Fill).class(
                cosmic::style::Text::Color(muted_text_color(&cosmic::theme::active())),
            )),
    );

    if let Some(high_low) = high_low {
        col = col.push(widget::text::caption(format!(
            "{} {high_low}",
            fl!("high-low")
        )));
    }

    col = col.push(widget::divider::horizontal::default());

    let feels = display_temperature(forecast.current.apparent_c, app.config.fahrenheit);
    let wind_direction = forecast.current.wind_direction_deg.or_else(|| {
        forecast
            .hourly
            .iter()
            .filter(|hour| hour.time.as_str() <= forecast.current.time.as_str())
            .rfind(|hour| hour.wind_direction_deg.is_some())
            .and_then(|hour| hour.wind_direction_deg)
    });
    let precip = forecast
        .daily
        .first()
        .map(|day| format!("{}%", day.precip_probability))
        .unwrap_or_else(|| "—".into());

    col = col.push(stat_row(
        fl!("feels-like"),
        format!("{feels}°{}", app.unit_suffix()),
        fl!("humidity"),
        format!("{}%", forecast.current.humidity),
    ));
    col = col.push(
        widget::Row::new()
            .push(wind_stat_cell(
                fl!("wind"),
                forecast.current.wind_kmh,
                wind_direction,
                app.config.fahrenheit,
            ))
            .push(stat_cell(fl!("precip"), precip)),
    );

    let headline_air = app.air_now.as_ref().map(|now| &now.reading).or_else(|| {
        app.air
            .as_ref()
            .filter(|_| !app.air_unavailable)
            .and_then(|air| air.current.as_ref())
    });
    if let Some(current) = headline_air
        && let Some(rounded) = round_aqi(current.us_aqi)
    {
        col = col.push(widget::text::caption(format_air_caption(rounded)));
    }

    if !app.config.zip.is_empty() {
        col = col.push(widget::text::caption(fl!(
            "zip-label",
            zip = app.config.zip.as_str()
        )));
    }

    col.into()
}

fn air_tab(app: &AppModel) -> Element<'_, Message> {
    let spacing = cosmic::theme::spacing();
    let mut col = widget::Column::new()
        .spacing(spacing.space_s)
        .push(widget::text::title4(fl!("air-title")));
    let model = app.air.as_ref().filter(|_| !app.air_unavailable);
    let air_now = app.air_now.as_ref();
    if air_now.is_none() && model.is_none() {
        col = col
            .push(widget::text::body(fl!("air-unavailable")))
            .push(widget::text::caption(fl!("air-forecast-unchanged")));
    } else {
        let anchor = app
            .forecast
            .as_ref()
            .map(|forecast| forecast.current.time.as_str())
            .unwrap_or("");
        let model_current = model.and_then(|air| air.current.as_ref());
        let headline_aqi = air_now
            .map(|now| &now.reading)
            .or(model_current)
            .and_then(|reading| round_aqi(reading.us_aqi));
        if let Some(rounded) = headline_aqi {
            let category = aqi_category(rounded);
            col = col.push(widget::text::title3(format!(
                "{rounded}   {}",
                category.name()
            )));
        }
        let headline_category = headline_aqi.map(aqi_category);

        if let Some(now) = air_now {
            col = col.push(widget::text::caption(airnow_meta(now)));
            if let Some(category) = headline_category {
                for line in air_outlook_lines(app, category) {
                    col = col.push(widget::text::body(line));
                }
            }
            col = col.push(pollutant_pairs(&now.reading));
        }

        if let Some(air) = model {
            if let Some(current) = &air.current
                && let Some(rounded) = round_aqi(current.us_aqi)
            {
                let label = dominant_pollutant(current).map_or_else(
                    || fl!("air-model"),
                    |pollutant| format!("{} · {}", fl!("air-model"), pollutant.label()),
                );
                col = col.push(widget::text::caption(label));
                if air_now.is_some() {
                    col = col.push(widget::text::body(format_air_caption(rounded)));
                } else if let Some(category) = headline_category {
                    for line in air_outlook_lines(app, category) {
                        col = col.push(widget::text::body(line));
                    }
                }
                col = col.push(pollutant_pairs(current));
            }
            if air.daily.iter().any(|day| day.max_aqi.is_some()) {
                col = col.push(widget::text::caption(fl!("air-forecast")));
            }
            for day in &air.daily {
                if let Some(max) = day.max_aqi {
                    let label = if anchor.starts_with(&day.date) {
                        fl!("air-today")
                    } else {
                        day.date.clone()
                    };
                    col = col.push(widget::text::body(format!(
                        "{label}   {max} {}",
                        aqi_category(max).name()
                    )));
                }
            }
        }
        let attribution = if air_now.is_some() {
            fl!("air-attribution-airnow")
        } else {
            fl!("air-attribution")
        };
        col = col.push(widget::text::caption(attribution));
        col = col.push(widget::button::link(fl!("airnow-map")).on_press(Message::OpenAirNow));
    }
    col = col.push(widget::divider::horizontal::default());
    col = col.push(pollen_section(app));
    col.into()
}

fn airnow_meta(air_now: &AirNowCurrent) -> String {
    let mut details = Vec::new();
    if let Some(area) = air_now
        .reporting_area
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
    {
        details.push(area);
    }
    if let Some(label) = air_now
        .observed_label
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
    {
        details.push(label);
    }
    if details.is_empty() {
        fl!("air-airnow")
    } else {
        fl!("air-airnow-meta", details = details.join(" · "))
    }
}

fn air_outlook_lines(app: &AppModel, category: AqiCategory) -> Vec<String> {
    let pollen_band = app
        .pollen
        .forecast
        .as_ref()
        .and_then(|forecast| forecast.days.first())
        .and_then(PollenDay::worst_band);
    let pollen_blocks_air_oneliner = app.pollen.forecast.is_none()
        && matches!(
            app.pollen.request,
            PollenRequest::NoKey | PollenRequest::Quota | PollenRequest::Error
        );
    if let Some(band) = pollen_band {
        vec![
            aqi_oneliner(category, false).to_string(),
            fl_air_pollen_outlook(category, band),
        ]
    } else if pollen_blocks_air_oneliner {
        vec![fl_air_oneliner(category)]
    } else {
        vec![aqi_oneliner(category, false).to_string()]
    }
}

fn fl_air_oneliner(category: AqiCategory) -> String {
    match category {
        AqiCategory::Good => fl!("air-oneliner-good"),
        AqiCategory::Moderate => fl!("air-oneliner-moderate"),
        AqiCategory::UnhealthySensitive => fl!("air-oneliner-unhealthy-sensitive"),
        AqiCategory::Unhealthy => fl!("air-oneliner-unhealthy"),
        AqiCategory::VeryUnhealthy => fl!("air-oneliner-very-unhealthy"),
        AqiCategory::Hazardous => fl!("air-oneliner-hazardous"),
    }
}

fn fl_air_pollen_outlook(air: AqiCategory, pollen: PollenBand) -> String {
    let parts = air_pollen_outlook_parts(air, pollen);
    let air_phrase = match parts.air {
        AirPollenOutlookAir::GoodClean => fl!("air-pollen-phrase-good"),
        AirPollenOutlookAir::Moderate => fl!("air-pollen-phrase-moderate"),
        AirPollenOutlookAir::UnhealthySensitive => fl!("air-pollen-phrase-unhealthy-sensitive"),
        AirPollenOutlookAir::Unhealthy => fl!("air-pollen-phrase-unhealthy"),
        AirPollenOutlookAir::VeryUnhealthy => fl!("air-pollen-phrase-very-unhealthy"),
        AirPollenOutlookAir::Hazardous => fl!("air-pollen-phrase-hazardous"),
    };
    let connector = match parts.connector {
        AirPollenConnector::And => fl!("air-pollen-connector-and"),
        AirPollenConnector::But => fl!("air-pollen-connector-but"),
    };
    let level = match parts.pollen {
        PollenBand::Low => fl!("air-pollen-level-low"),
        PollenBand::Moderate => fl!("air-pollen-level-moderate"),
        PollenBand::High => fl!("air-pollen-level-high"),
        PollenBand::VeryHigh => fl!("air-pollen-level-very-high"),
    };
    fl!(
        "air-pollen-outlook",
        air = air_phrase,
        connector = connector,
        level = level
    )
}

/// Pollen forecast under air quality. Regional model, one reading per place.
fn pollen_section(app: &AppModel) -> Element<'_, Message> {
    let spacing = cosmic::theme::spacing();
    let mut col = widget::Column::new()
        .spacing(spacing.space_xs)
        .padding([0.0, 8.0, 0.0, 0.0])
        .push(widget::text::title4(fl!("pollen-title")));
    let Some(forecast) = &app.pollen.forecast else {
        let (line, note) = if app.pollen.request == PollenRequest::Idle && !app.weather_loading {
            (fl!("pollen-unavailable"), fl!("pollen-unavailable-note"))
        } else {
            pollen_placeholder(app.pollen.request)
        };
        col = col
            .push(widget::text::body(line))
            .push(widget::text::caption(note));
        if app.pollen.request == PollenRequest::NoKey {
            col = col.push(
                widget::Row::new()
                    .spacing(spacing.space_xs)
                    .push(
                        widget::button::link(fl!("pollen-open-settings"))
                            .on_press(Message::SelectTab(PopupTab::Settings)),
                    )
                    .push(
                        widget::button::link(fl!("pollen-link")).on_press(Message::OpenAtmospore),
                    ),
            );
        }
        return col.into();
    };

    let local_today = app
        .forecast
        .as_ref()
        .map(|forecast| forecast.current.time.as_str())
        .and_then(|time| time.get(..10))
        .unwrap_or("");
    let today = forecast.days.first();
    col = col.push(widget::text::caption(fl!("pollen-regional")));
    if let Some(today) = today {
        col = col.push(pollen_current(today, local_today));
        col = col.push(pollen_type_rows(today));
    }
    col = col.push(widget::text::body(fl!("pollen-next-days")));
    col = col.push(pollen_band_strip(forecast, local_today));
    col = col.push(pollen_day_table(forecast, local_today));
    if let Some(today) = today.filter(|today| !today.species.is_empty()) {
        // A real payload can list dozens of species at zero grains. Keep the
        // rows that carry a signal above the fold and fold the rest behind a
        // toggle, so the whole list stays one click away.
        let (signal, quiet): (Vec<&PollenSpecies>, Vec<&PollenSpecies>) = today
            .species
            .iter()
            .partition(|species| pollen_species_has_signal(species));
        col = col.push(widget::text::body(fl!("pollen-top-species")));
        col = col.push(pollen_species_list(&signal, spacing.space_xxxs));
        if !quiet.is_empty() {
            let label = if app.show_quiet_species {
                fl!("pollen-hide-species", count = quiet.len())
            } else {
                fl!("pollen-show-species", count = quiet.len())
            };
            col = col.push(widget::button::link(label).on_press(Message::ToggleQuietSpecies));
            if app.show_quiet_species {
                col = col.push(
                    widget::container(pollen_species_list(&quiet, spacing.space_xxxs))
                        .padding(8)
                        .width(Length::Fill)
                        .style(pollen_card_style),
                );
            }
        }
    }
    match app.pollen.request {
        PollenRequest::Quota => {
            col = col.push(widget::text::caption(fl!("pollen-quota-note")));
        }
        PollenRequest::Error => {
            col = col.push(widget::text::caption(fl!("pollen-error-kept")));
        }
        _ => {}
    }
    col = col.push(widget::text::caption(fl!("pollen-attribution")));
    col = col.push(widget::button::link(fl!("pollen-link")).on_press(Message::OpenAtmospore));
    col.into()
}

fn pollen_placeholder(request: PollenRequest) -> (String, String) {
    match request {
        PollenRequest::Quota => (fl!("pollen-quota"), fl!("pollen-quota-note")),
        PollenRequest::Error => (fl!("pollen-unavailable"), fl!("pollen-unavailable-note")),
        PollenRequest::NoKey => (fl!("pollen-no-key"), fl!("pollen-no-key-note")),
        PollenRequest::Idle | PollenRequest::Loading => {
            (fl!("pollen-loading"), fl!("pollen-loading-note"))
        }
    }
}

fn pollen_current(today: &PollenDay, local_today: &str) -> Element<'static, Message> {
    let spacing = cosmic::theme::spacing();
    let worst = today.worst_band();
    let mut head = widget::Row::new()
        .spacing(spacing.space_xxs)
        .align_y(Alignment::Center);
    if let Some(band) = worst {
        head = head
            .push(pollen_swatch(band))
            .push(widget::text::title3(band.name()));
    } else {
        head = head.push(widget::text::title3(fl!("pollen-no-signal")));
    }
    head = head.push(widget::text::caption(day_label(&today.date, local_today)));
    let advice = worst
        .map(PollenBand::advice)
        .map(str::to_string)
        .unwrap_or_else(|| fl!("pollen-no-signal-note"));
    widget::Column::new()
        .spacing(spacing.space_xxxs)
        .push(head)
        .push(widget::text::body(advice))
        .into()
}

fn pollen_species_list(species: &[&PollenSpecies], gap: u16) -> Element<'static, Message> {
    widget::Column::with_children(species.iter().map(|species| pollen_species_row(species)))
        .spacing(gap)
        .into()
}

/// One species line: name on the left, then grains, swatch, and band.
fn pollen_species_row(species: &PollenSpecies) -> Element<'static, Message> {
    let spacing = cosmic::theme::spacing();
    let mut row = widget::Row::new()
        .spacing(spacing.space_xs)
        .align_y(Alignment::Center)
        .push(widget::text::caption(species.name.clone()).width(Length::Fill));
    if let Some(value) = species.value {
        row = row.push(widget::text::caption(fl!(
            "pollen-grains",
            value = format_pollen_grains(value)
        )));
    }
    row.push(pollen_swatch(species.band))
        .push(widget::text::caption(species.band.name()))
        .into()
}

/// Card plate behind the folded species list. Matches the popup card border.
fn pollen_card_style(theme: &cosmic::Theme) -> cosmic::widget::container::Style {
    cosmic::widget::container::Style {
        background: Some(theme.cosmic().background(false).component.base.into()),
        border: cosmic::iced::Border {
            width: 1.0,
            radius: 12.0.into(),
            color: Color::from(theme.cosmic().background(false).divider),
        },
        ..Default::default()
    }
}

fn pollen_type_rows(today: &PollenDay) -> Element<'static, Message> {
    let spacing = cosmic::theme::spacing();
    let mut col = widget::Column::new()
        .spacing(spacing.space_xxxs)
        .width(Length::Fill);
    for reading in &today.readings {
        let mut row = widget::Row::new()
            .spacing(spacing.space_xs)
            .align_y(Alignment::Center)
            .width(Length::Fill)
            .push(widget::text::caption(reading.pollen_type.label()).width(Length::Fixed(64.0)));
        if let Some(band) = reading.band {
            row = row
                .push(pollen_swatch(band))
                .push(widget::text::body(band.name()));
        } else {
            row = row.push(widget::text::caption(fl!("pollen-unavailable-value")));
        }
        if let Some(value) = reading.value {
            row = row
                .push(widget::Space::new().width(Length::Fill))
                .push(widget::text::caption(fl!(
                    "pollen-grains",
                    value = format_pollen_grains(value)
                )));
        }
        col = col.push(row);
    }
    col.into()
}

/// Compact five-day band strip above the day table. Same colors as the swatches.
fn pollen_band_strip(forecast: &PollenForecast, local_today: &str) -> Element<'static, Message> {
    let spacing = cosmic::theme::spacing();
    let mut strip = widget::Row::new()
        .spacing(spacing.space_xxs)
        .width(Length::Fill);
    for day in forecast.days.iter().take(5) {
        // A missing band keeps the muted bar and the day label, so every
        // column stays one line tall and the labels line up.
        let column = widget::Column::new()
            .spacing(spacing.space_xxxs)
            .align_x(Alignment::Center)
            .width(Length::FillPortion(1))
            .push(pollen_band_bar(day.overall))
            .push(widget::text::caption(day_label(&day.date, local_today)));
        strip = strip.push(column);
    }
    strip.into()
}

fn pollen_band_bar(band: Option<PollenBand>) -> Element<'static, Message> {
    let fill = band.map(PollenBand::swatch_rgb);
    widget::container(
        widget::Space::new()
            .width(Length::Fill)
            .height(Length::Fixed(8.0)),
    )
    .width(Length::Fill)
    .height(Length::Fixed(8.0))
    .style(move |theme: &cosmic::Theme| {
        let color = match fill {
            Some((red, green, blue)) => Color::from_rgb(
                f32::from(red) / 255.0,
                f32::from(green) / 255.0,
                f32::from(blue) / 255.0,
            ),
            None => theme.cosmic().background(false).divider.into(),
        };
        cosmic::widget::container::Style {
            background: Some(color.into()),
            border: cosmic::iced::Border {
                width: 1.0,
                radius: 4.0.into(),
                color: Color::from(theme.cosmic().background(false).divider),
            },
            ..Default::default()
        }
    })
    .into()
}

fn pollen_day_table(forecast: &PollenForecast, local_today: &str) -> Element<'static, Message> {
    let spacing = cosmic::theme::spacing();
    let mut table = widget::Column::new().spacing(spacing.space_xxxs);
    let mut head = widget::Row::new()
        .spacing(spacing.space_xxs)
        .width(Length::Fill)
        .push(widget::text::caption("").width(Length::Fixed(56.0)));
    for label in [
        fl!("pollen-day-all"),
        fl!("pollen-day-trees"),
        fl!("pollen-day-grass"),
        fl!("pollen-day-weeds"),
    ] {
        head = head.push(widget::text::caption(label).width(Length::FillPortion(1)));
    }
    table = table.push(head);
    for day in &forecast.days {
        let mut row = widget::Row::new()
            .spacing(spacing.space_xxs)
            .width(Length::Fill)
            .push(
                widget::text::caption(day_label(&day.date, local_today)).width(Length::Fixed(56.0)),
            )
            .push(pollen_day_cell(day.overall, fl!("pollen-no-data")));
        for reading in &day.readings {
            row = row.push(pollen_day_cell(reading.band, fl!("pollen-no-reading")));
        }
        table = table.push(row);
    }
    table.into()
}

fn pollen_day_cell(band: Option<PollenBand>, missing: String) -> Element<'static, Message> {
    let spacing = cosmic::theme::spacing();
    let row = widget::Row::new()
        .spacing(spacing.space_xxxs)
        .align_y(Alignment::Center)
        .width(Length::FillPortion(1));
    match band {
        Some(band) => row
            .push(pollen_swatch(band))
            .push(widget::text::caption(band.name()))
            .into(),
        None => row.push(widget::text::caption(missing)).into(),
    }
}

fn pollen_swatch(band: PollenBand) -> Element<'static, Message> {
    let (red, green, blue) = band.swatch_rgb();
    widget::container(
        widget::Space::new()
            .width(Length::Fixed(8.0))
            .height(Length::Fixed(8.0)),
    )
    .width(Length::Fixed(8.0))
    .height(Length::Fixed(8.0))
    .style(
        move |theme: &cosmic::Theme| cosmic::widget::container::Style {
            background: Some(
                Color::from_rgb(
                    f32::from(red) / 255.0,
                    f32::from(green) / 255.0,
                    f32::from(blue) / 255.0,
                )
                .into(),
            ),
            border: cosmic::iced::Border {
                width: 1.0,
                radius: 4.0.into(),
                color: Color::from(theme.cosmic().background(false).divider),
            },
            ..Default::default()
        },
    )
    .into()
}

fn pollutant_pairs(current: &coldfront_core::AirReading) -> Element<'_, Message> {
    let spacing = cosmic::theme::spacing();
    let mut row = widget::Row::new().spacing(spacing.space_m);
    for (index, pollutant) in POLLUTANTS.iter().take(4).enumerate() {
        let value = round_aqi(current.components[index])
            .map(|aqi| format!("{aqi}"))
            .unwrap_or_else(|| "—".into());
        row = row.push(
            widget::Column::new()
                .push(widget::text::caption(pollutant.label()))
                .push(widget::text::body(value)),
        );
    }
    row.into()
}

fn alerts_tab(app: &AppModel) -> Element<'_, Message> {
    let spacing = cosmic::theme::spacing();
    if app.alerts.is_empty() {
        return widget::container(
            widget::Column::new()
                .spacing(spacing.space_xs)
                .align_x(Alignment::Center)
                .push(
                    widget::icon::from_name("weather-clear-symbolic")
                        .size(48)
                        .symbolic(true),
                )
                .push(widget::text::title4(fl!("no-active-alerts")))
                .push(widget::text::caption(fl!("area-clear"))),
        )
        .align_x(Alignment::Center)
        .width(Length::Fill)
        .into();
    }

    let mut list = widget::list_column();
    for (index, alert) in app.alerts.iter().take(3).enumerate() {
        let mut item = widget::Column::new().spacing(spacing.space_xxxs).push(
            widget::Row::new()
                .spacing(spacing.space_xxs)
                .align_y(Alignment::Center)
                .push(
                    widget::icon::from_name("dialog-warning-symbolic")
                        .size(16)
                        .symbolic(true),
                )
                .push(widget::text::body(alert.event.clone())),
        );
        let meta = [alert.severity.trim(), alert.urgency.trim()]
            .into_iter()
            .filter(|value| !value.is_empty())
            .collect::<Vec<_>>()
            .join(" · ");
        if !meta.is_empty() {
            item = item.push(widget::text::caption(meta));
        }
        if !alert.headline.is_empty() {
            item = item.push(widget::text::caption(alert.headline.clone()));
        }
        let starts = alert_start_time(&alert.onset, &alert.headline);
        let ends = format_alert_time(&alert.ends);
        let has_details = !alert.description.is_empty()
            || !alert.instruction.is_empty()
            || starts.is_some()
            || !ends.is_empty()
            || !alert.sender_name.is_empty();
        let expanded = app.expanded_alerts.contains(&index);
        if has_details {
            let label = if expanded {
                fl!("alert-hide-details", event = alert.event.clone())
            } else {
                fl!("alert-show-details", event = alert.event.clone())
            };
            item =
                item.push(widget::button::link(label).on_press(Message::ToggleAlertDetails(index)));
        }
        if expanded {
            if !alert.description.is_empty() {
                item = item.push(widget::text::body(alert.description.clone()));
            }
            if !alert.instruction.is_empty() {
                item = item.push(widget::text::caption(fl!("alert-instruction")));
                item = item.push(widget::text::body(alert.instruction.clone()));
            }
            if let Some(starts) = starts {
                item = item.push(widget::text::caption(fl!("alert-starts", time = starts)));
            }
            if !ends.is_empty() {
                item = item.push(widget::text::caption(fl!("alert-ends", time = ends)));
            }
            if !alert.sender_name.is_empty() {
                item = item.push(widget::text::caption(fl!(
                    "alert-issued-by",
                    sender = alert.sender_name.clone()
                )));
            }
        }
        list = list.add(item);
    }
    list.into()
}

fn radar_tab(app: &AppModel) -> Element<'_, Message> {
    let spacing = cosmic::theme::spacing();
    let (width, height) = app.map_size();
    let stage_background = stage_fill(&cosmic::theme::active());
    let map: Element<'_, Message> = if app.radar_mode == RadarMode::Flat && app.flat_stage_ready() {
        let stage = TileStage {
            plan: app.stage_plan(),
            background: stage_background,
        };
        widget::canvas(stage)
            .width(Length::Fixed(width as f32))
            .height(Length::Fixed(height as f32))
            .into()
    } else if let Some(handle) = &app.map_handle {
        let (settled_w, settled_h) = app.settled_map_size();
        let stage = RadarStage {
            handle: handle.clone(),
            transform: app.board_transform(),
            settled_width: settled_w as f32,
            settled_height: settled_h as f32,
            low_res: app.gesture_low_res(),
            background: stage_background,
        };
        widget::canvas(stage)
            .width(Length::Fixed(width as f32))
            .height(Length::Fixed(height as f32))
            .into()
    } else if app.map_loading || app.weather_loading {
        map_placeholder(fl!("loading-radar"), width, height)
    } else if let Some(error) = &app.map_error {
        map_placeholder(error.clone(), width, height)
    } else if !app.config.has_weather_location() {
        map_placeholder(fl!("enter-zip"), width, height)
    } else {
        map_placeholder(fl!("loading-radar"), width, height)
    };

    // Pan/zoom only on the canvas. Overlay widgets above return None outside
    // their controls so Stack still delivers events to this mouse_area.
    let interaction = if app.dragging() {
        mouse::Interaction::Grabbing
    } else {
        mouse::Interaction::Grab
    };
    let map = widget::mouse_area(map)
        .on_press(Message::MapPress)
        .on_release(Message::MapRelease)
        .on_move(Message::MapMove)
        .on_exit(Message::MapLeave)
        .on_scroll(Message::MapScroll)
        .interaction(interaction);

    let expand_icon = if app.radar_expanded {
        "view-restore-symbolic"
    } else {
        "view-fullscreen-symbolic"
    };
    let expand_tip = if app.radar_expanded {
        fl!("tooltip-radar-restore")
    } else {
        fl!("tooltip-radar-expand")
    };
    let relief = app.radar_mode == crate::app::RadarMode::Relief;
    let mode_label = if relief {
        fl!("radar-mode-relief")
    } else {
        fl!("radar-mode-flat")
    };
    let mode_tip = if relief {
        fl!("tooltip-radar-flat")
    } else {
        fl!("tooltip-radar-relief")
    };

    let zoom_controls = widget::Column::new()
        .spacing(0)
        .width(Length::Fixed(MAP_CONTROL_SIZE))
        .push(map_mode_button(mode_label, mode_tip, relief))
        .push(widget::divider::horizontal::default())
        .push(map_button(
            "list-add-symbolic",
            Message::ZoomIn,
            fl!("tooltip-zoom-in"),
        ))
        .push(widget::divider::horizontal::default())
        .push(map_button(
            "list-remove-symbolic",
            Message::ZoomOut,
            fl!("tooltip-zoom-out"),
        ))
        .push(widget::divider::horizontal::default())
        .push(map_button(
            "find-location-symbolic",
            Message::Recenter,
            fl!("tooltip-recenter"),
        ))
        .push(widget::divider::horizontal::default())
        .push(map_button(
            expand_icon,
            Message::ToggleRadarExpand,
            expand_tip,
        ));

    let plate = widget::container(zoom_controls)
        .width(Length::Shrink)
        .style(chip_style);

    // Align plate top-right. Empty Fill area reports no interaction, so pan works.
    let zoom_overlay = widget::container(plate)
        .width(Length::Fill)
        .height(Length::Fill)
        .align_x(cosmic::iced::alignment::Horizontal::Right)
        .align_y(cosmic::iced::alignment::Vertical::Top)
        .padding([8, 10]);

    let clock = widget::container(widget::text::caption(app.current_frame_clock()))
        .padding([4, 8])
        .style(chip_style);
    let mut top_left = widget::Column::new()
        .spacing(spacing.space_xxxs)
        .push(clock);
    // Discoverable once, then out of the way: the first pan, orbit, or zoom
    // clears it. Relief has one extra gesture to name.
    if app.show_gesture_hint() {
        let hint = if app.radar_mode == crate::app::RadarMode::Relief {
            fl!("radar-hint-relief")
        } else {
            fl!("radar-hint")
        };
        top_left = top_left.push(
            widget::container(widget::text::caption(hint))
                .padding([4, 8])
                .style(chip_style),
        );
    }
    let clock_overlay = widget::container(top_left)
        .width(Length::Fill)
        .height(Length::Fill)
        .align_x(cosmic::iced::alignment::Horizontal::Left)
        .align_y(cosmic::iced::alignment::Vertical::Top)
        .padding([8, 10]);

    let play = if app.playing {
        fl!("pause")
    } else {
        fl!("play")
    };
    // On-map timeline: lookback · slider · Now · Play · speed. Stays visible in
    // both compact and fullscreen (below-map row was clipped by 480×440 chrome).
    let timeline = widget::container(
        widget::Row::new()
            .spacing(spacing.space_xs)
            .align_y(Alignment::Center)
            .push(widget::tooltip::tooltip(
                widget::button::text(app.radar_lookback_label())
                    .on_press(Message::CycleRadarLookback),
                widget::text::body(fl!("tooltip-radar-lookback")),
                widget::tooltip::Position::Top,
            ))
            .push(
                widget::slider(
                    0..=app.frame_count(),
                    app.frame_index(),
                    Message::FrameSlider,
                )
                .width(Length::Fill),
            )
            .push(widget::text::caption(fl!("now")))
            .push(widget::button::text(play).on_press(Message::TogglePlay))
            .push(widget::tooltip::tooltip(
                widget::button::text(app.radar_speed_label()).on_press(Message::CycleRadarSpeed),
                widget::text::body(fl!("tooltip-radar-speed")),
                widget::tooltip::Position::Top,
            )),
    )
    .width(Length::Fill)
    .padding([6, 8])
    .style(popup_plate_fill);

    let timeline_overlay = widget::Column::new()
        .width(Length::Fill)
        .height(Length::Fill)
        .push(widget::space::vertical())
        .push(timeline);

    let stage = cosmic::iced::widget::Stack::new()
        .width(Length::Fixed(width as f32))
        .height(Length::Fixed(height as f32))
        .push(map)
        .push(clock_overlay)
        .push(zoom_overlay)
        .push(timeline_overlay)
        .clip(true);

    let mut col = widget::Column::new()
        .spacing(spacing.space_xxs)
        .width(Length::Fill)
        .push(stage)
        .push(widget::text::caption(format!(
            "{} · {}",
            app.current_frame_caption(),
            app.basemap_caption()
        )));

    if app.radar_mode == crate::app::RadarMode::Relief
        && app.relief_empty
        && app.map_handle.is_some()
    {
        col = col.push(widget::text::caption(fl!("radar-no-echoes")));
    }
    if app.radar_tiles == 0 && (app.flat_stage_ready() || app.map_handle.is_some()) {
        col = col.push(widget::text::caption(fl!("radar-missing")));
    }
    if let Some(error) = &app.map_error {
        col = col.push(widget::text::caption(error.clone()));
    }
    col.into()
}

fn hourly_tab(app: &AppModel) -> Element<'_, Message> {
    let spacing = cosmic::theme::spacing();
    let Some(forecast) = &app.forecast else {
        let label = if app.weather_loading {
            fl!("loading")
        } else {
            fl!("enter-zip")
        };
        return widget::text::body(label).into();
    };

    let hours = next_hours(forecast, 24);
    let temps: Vec<f64> = hours
        .iter()
        .map(|hour| {
            f64::from(display_temperature(
                hour.temperature_c,
                app.config.fahrenheit,
            ))
        })
        .collect();
    let points = chart_points(
        &temps,
        f64::from(HOUR_COLUMN),
        f64::from(CHART_HEIGHT),
        f64::from(CHART_PAD),
    );
    let theme = cosmic::theme::active();
    let accent = accent_fill(&theme);
    let strip_width = HOUR_COLUMN * hours.len().max(1) as f32;

    let mut strip = widget::Row::new().width(Length::Fixed(strip_width));
    for (index, hour) in hours.iter().enumerate() {
        let info = hour_display_condition(hour);
        let temp = temps[index] as i32;
        let pop = hour
            .precip_probability
            .map(|value| format!("{value}%"))
            .unwrap_or_else(|| "—".into());
        let wind = format_hour_wind_strip(
            hour.wind_kmh,
            hour.wind_direction_deg,
            app.config.fahrenheit,
        );
        // Theme widgets instead of a canvas layer: a cached radar frame used to
        // show through here and the strip ignored the palette.
        let marker_y = points
            .get(index)
            .map_or(CHART_HEIGHT / 2.0, |point| point.y as f32);
        let marker_top = (marker_y - MARKER_HEIGHT / 2.0).clamp(0.0, CHART_HEIGHT - MARKER_HEIGHT);
        let marker = widget::container(widget::space::horizontal())
            .width(Length::Fixed(HOUR_COLUMN))
            .height(Length::Fixed(MARKER_HEIGHT))
            .style(move |_theme| cosmic::widget::container::Style {
                background: Some(accent.into()),
                border: cosmic::iced::Border {
                    radius: (MARKER_HEIGHT / 2.0).into(),
                    ..Default::default()
                },
                ..Default::default()
            });
        let chart_cell = widget::Column::new()
            .width(Length::Fixed(HOUR_COLUMN))
            .height(Length::Fixed(CHART_HEIGHT))
            .push(widget::space::vertical().height(Length::Fixed(marker_top)))
            .push(marker)
            .push(widget::space::vertical());

        strip = strip.push(
            widget::Column::new()
                .spacing(spacing.space_xxxs)
                .align_x(Alignment::Center)
                .width(Length::Fixed(HOUR_COLUMN))
                .push(weather_icon(
                    display_icon_for_condition(info, hour.is_day),
                    26.0,
                ))
                .push(widget::text::heading(format!("{temp}°")))
                .push(widget::text::caption(pop))
                .push(hour_wind_row(hour.wind_direction_deg, wind))
                .push(chart_cell)
                .push(widget::text::caption(hour_label(&hour.time, index == 0))),
        );
    }

    let strip = widget::container(strip).padding([0.0, 0.0, HOUR_SCROLLBAR_BAND, 0.0]);

    widget::scrollable(strip)
        .direction(ScrollDir::Horizontal(
            Scrollbar::new().width(8).scroller_width(8).padding(4),
        ))
        .width(Length::Fill)
        .into()
}

fn forecast_tab(app: &AppModel) -> Element<'_, Message> {
    let spacing = cosmic::theme::spacing();
    let Some(forecast) = &app.forecast else {
        let label = if app.weather_loading {
            fl!("loading")
        } else {
            fl!("enter-zip")
        };
        return widget::text::body(label).into();
    };
    let today = forecast
        .current
        .time
        .get(..10)
        .unwrap_or(&forecast.current.time)
        .to_string();
    let lows: Vec<f64> = forecast
        .daily
        .iter()
        .map(|day| f64::from(display_temperature(day.temp_min_c, app.config.fahrenheit)))
        .collect();
    let highs: Vec<f64> = forecast
        .daily
        .iter()
        .map(|day| f64::from(display_temperature(day.temp_max_c, app.config.fahrenheit)))
        .collect();
    let scale_min = lows.iter().copied().fold(f64::INFINITY, f64::min);
    let scale_max = highs.iter().copied().fold(f64::NEG_INFINITY, f64::max);

    let selected = app.selected_forecast_day;
    let scroll_content_width = forecast_tab_scroll_content_width(
        crate::app::POPUP_WIDTH,
        spacing.space_l as f32,
        spacing.space_xxs as f32,
    );
    let condition_column_width = forecast_condition_column_width(
        scroll_content_width,
        spacing.space_xxxs as f32,
        spacing.space_xs as f32,
    );
    let mut col = widget::Column::new().spacing(spacing.space_xxxs);
    for (index, day) in forecast.daily.iter().enumerate() {
        let info = daytime_display_condition(forecast, &day.date);
        let wind_dir = daytime_wind_direction_degrees(forecast, &day.date);
        let low = lows[index];
        let high = highs[index];
        let bar = range_placement(lows[index], highs[index], scale_min, scale_max);
        let is_selected = selected == Some(index);
        let wind_cell: Element<'_, Message> = if let Some(wind_kmh) = day.wind_max_kmh {
            let text = format_hour_wind_strip(wind_kmh, wind_dir, app.config.fahrenheit);
            let mut wind_row = widget::Row::new()
                .spacing(spacing.space_xxxs)
                .align_y(Alignment::Center);
            if let Some(direction) = wind_dir {
                wind_row = wind_row.push(wind_vane_icon(direction, 10.0));
            }
            wind_row = wind_row.push(
                widget::text::caption(text).wrapping(cosmic::iced::widget::text::Wrapping::None),
            );
            wind_row.into()
        } else {
            widget::text::caption("—").into()
        };
        let row = widget::Row::new()
            .spacing(spacing.space_xxxs)
            .align_y(Alignment::Center)
            .push(
                widget::text::body(day_list_label(&day.date, &today))
                    .width(Length::Fixed(FORECAST_ROW_DAY_COL)),
            )
            .push(weather_icon(
                display_icon_for_condition(info, true),
                FORECAST_ROW_ICON_COL,
            ))
            .push(
                widget::text::caption(info.label)
                    .width(Length::Fixed(condition_column_width))
                    .height(Length::Fixed(FORECAST_CONDITION_LINE_HEIGHT))
                    .ellipsize(Ellipsize::End(EllipsizeHeightLimit::Lines(1))),
            )
            .push(
                widget::text::caption(format!("{}%", day.precip_probability))
                    .width(Length::Fixed(FORECAST_ROW_POP_COL)),
            )
            .push(widget::container(wind_cell).width(Length::Fixed(FORECAST_ROW_WIND_COL)))
            .push(
                widget::text::caption(format!("{low}°"))
                    .width(Length::Fixed(FORECAST_ROW_LOW_TEMP_COL)),
            )
            .push(range_bar(bar.left, bar.width))
            .push(
                widget::text::body(format!("{high}°"))
                    .width(Length::Fixed(FORECAST_ROW_HIGH_TEMP_COL)),
            );
        // A button, not a mouse_area: theme hover plus keyboard activation.
        col = col.push(
            widget::button::custom(row)
                .padding([spacing.space_xxs, spacing.space_xs])
                .width(Length::Fill)
                .on_press(Message::SelectForecastDay(index))
                .class(forecast_row_class(is_selected)),
        );
        if is_selected {
            col = col.push(
                widget::container(day_details_panel(
                    forecast,
                    day,
                    &day_header_label(&day.date, &today),
                    app.config.fahrenheit,
                ))
                .padding([spacing.space_xs, spacing.space_s])
                .width(Length::Fill)
                .style(|theme| {
                    let cosmic = theme.cosmic();
                    let mut style = popup_plate_fill(theme);
                    style.border = cosmic::iced::Border {
                        width: 1.0,
                        radius: cosmic.corner_radii.radius_s.into(),
                        color: style.border.color,
                    };
                    style
                }),
            );
        }
    }
    col.into()
}

/// Selectable 10-day row, styled like the map control buttons: the theme
/// supplies the text, so the class only paints a surface. `Button::Text` would
/// paint accent text and `Button::ListItem` would flatten the muted captions,
/// and a bare `mouse_area` had no hover cue at all.
fn forecast_row_class(selected: bool) -> cosmic::theme::Button {
    cosmic::theme::Button::Custom {
        active: Box::new(move |focused, theme| forecast_row_style(theme, focused, selected, false)),
        disabled: Box::new(move |theme| forecast_row_style(theme, false, selected, false)),
        hovered: Box::new(move |focused, theme| forecast_row_style(theme, focused, selected, true)),
        pressed: Box::new(move |focused, theme| forecast_row_style(theme, focused, selected, true)),
    }
}

fn forecast_row_style(
    theme: &cosmic::Theme,
    focused: bool,
    selected: bool,
    hovered: bool,
) -> cosmic::widget::button::Style {
    let cosmic = theme.cosmic();
    let surface = cosmic.background(false);
    let mut style = cosmic::widget::button::Style::new();
    let fill = if hovered {
        Color::from(surface.component.hover)
    } else if selected {
        Color::from(surface.component.base)
    } else {
        Color::TRANSPARENT
    };
    style.background = Some(fill.into());
    style.border_radius = cosmic.corner_radii.radius_s.into();
    if selected {
        style.border_width = 1.0;
        style.border_color = cosmic.accent_color().into();
    }
    if focused {
        style.outline_width = 1.0;
        style.outline_color = cosmic.accent_color().into();
    }
    style
}

fn day_details_panel(
    forecast: &Forecast,
    day: &Day,
    title: &str,
    fahrenheit: bool,
) -> Element<'static, Message> {
    let spacing = cosmic::theme::spacing();
    let info = daytime_display_condition(forecast, &day.date);
    let mut col = widget::Column::new()
        .spacing(spacing.space_xxs)
        .push(widget::text::heading(title.to_string()));
    col = col.push(detail_pair(fl!("conditions"), info.label.to_string()));
    col = col.push(detail_pair(
        fl!("day-summary"),
        daytime_summary(forecast, &day.date, fahrenheit),
    ));
    col = col.push(detail_pair(
        fl!("night-summary"),
        nighttime_summary(forecast, &day.date, fahrenheit),
    ));
    col = col.push(detail_pair(
        fl!("precip-chance"),
        format!("{}%", day.precip_probability),
    ));
    if let Some(humidity) = day.humidity_mean {
        col = col.push(detail_pair(fl!("humidity"), format!("{humidity}%")));
    }
    if let Some(mm) = day.precip_sum_mm.filter(|value| *value > 0.0) {
        col = col.push(detail_pair(
            fl!("precip-amount"),
            format_precip_amount_mm(mm, fahrenheit),
        ));
    }
    if let Some(wind) = day.wind_max_kmh {
        let direction = daytime_wind_direction_degrees(forecast, &day.date);
        col = col.push(detail_wind_pair(
            fl!("max-wind"),
            wind,
            direction,
            fahrenheit,
        ));
    }
    if let Some(sunrise) = day.sunrise.as_deref().and_then(format_clock_time) {
        col = col.push(detail_pair(fl!("sunrise"), sunrise));
    }
    if let Some(sunset) = day.sunset.as_deref().and_then(format_clock_time) {
        col = col.push(detail_pair(fl!("sunset"), sunset));
    }
    col.into()
}

fn detail_pair(label: String, value: String) -> Element<'static, Message> {
    let spacing = cosmic::theme::spacing();
    widget::Row::new()
        .spacing(spacing.space_s)
        .push(widget::text::caption(label).width(Length::Fixed(110.0)))
        .push(widget::text::body(value).width(Length::Fill))
        .into()
}

fn settings_tab(app: &AppModel) -> Element<'_, Message> {
    let spacing = cosmic::theme::spacing();
    let zip = widget::text_input(fl!("location-placeholder"), &app.zip_draft)
        .on_input(Message::ZipDraft)
        .on_submit(|_| Message::SaveZip)
        .width(Length::Fill);
    let key = widget::text_input(fl!("maptiler-placeholder"), &app.key_draft)
        .password()
        .on_input(Message::KeyDraft)
        .on_submit(|_| Message::SaveKey)
        .width(Length::Fill);
    let mut column = widget::Column::new()
        .spacing(spacing.space_xs)
        .width(Length::Fill)
        .push(widget::text::title4(fl!("tooltip-settings")))
        .push(
            widget::Row::new()
                .spacing(spacing.space_xs)
                .width(Length::Fill)
                .push(zip)
                .push(widget::button::suggested(fl!("save-location")).on_press(Message::SaveZip)),
        );
    if app.geocode_loading {
        column = column.push(widget::text::caption(fl!("searching-cities")));
    }
    if let Some(error) = app.geocode_error.as_deref() {
        column = column.push(widget::text::caption(error));
    }
    for (index, hit) in app.geocode_hits.iter().enumerate() {
        let label = format_geocode_label(hit);
        column = column.push(
            widget::button::standard(label)
                .on_press(Message::PickGeocode(index))
                .width(Length::Fill),
        );
    }
    column
        .push(widget::text::caption(fl!("units")))
        .push(
            widget::segmented_control::horizontal(&app.unit_model)
                .on_activate(Message::UnitActivated),
        )
        .push(widget::text::caption(fl!("maptiler-key")))
        .push(
            widget::Row::new()
                .spacing(spacing.space_xs)
                .width(Length::Fill)
                .push(key)
                .push(widget::button::standard(fl!("save-key")).on_press(Message::SaveKey))
                .push(key_icon_button(
                    "edit-clear-symbolic",
                    fl!("clear-key"),
                    Message::ClearMaptilerKey,
                ))
                .push(copy_key_button(
                    app.copied_key == Some(KeySource::Maptiler),
                    Message::CopyMaptilerKey,
                )),
        )
        .push(widget::text::caption(fl!("airnow-key")))
        .push(
            widget::Row::new()
                .spacing(spacing.space_xs)
                .width(Length::Fill)
                .push(
                    widget::text_input(fl!("airnow-placeholder"), &app.airnow_key_draft)
                        .password()
                        .on_input(Message::AirNowKeyDraft)
                        .on_submit(|_| Message::SaveAirNowKey)
                        .width(Length::Fill),
                )
                .push(widget::button::standard(fl!("save-key")).on_press(Message::SaveAirNowKey))
                .push(key_icon_button(
                    "edit-clear-symbolic",
                    fl!("clear-key"),
                    Message::ClearAirNowKey,
                ))
                .push(copy_key_button(
                    app.copied_key == Some(KeySource::Airnow),
                    Message::CopyAirNowKey,
                )),
        )
        .push(widget::text::caption(fl!("atmospore-key")))
        .push(
            widget::Row::new()
                .spacing(spacing.space_xs)
                .width(Length::Fill)
                .push(
                    widget::text_input(fl!("atmospore-placeholder"), &app.atmospore_key_draft)
                        .password()
                        .on_input(Message::AtmosporeKeyDraft)
                        .on_submit(|_| Message::SaveAtmosporeKey)
                        .width(Length::Fill),
                )
                .push(widget::button::standard(fl!("save-key")).on_press(Message::SaveAtmosporeKey))
                .push(key_icon_button(
                    "edit-clear-symbolic",
                    fl!("clear-key"),
                    Message::ClearAtmosporeKey,
                ))
                .push(copy_key_button(
                    app.copied_key == Some(KeySource::Atmospore),
                    Message::CopyAtmosporeKey,
                )),
        )
        .push(widget::settings::item(
            fl!("osm-basemap"),
            widget::toggler(app.config.allow_osm_basemap).on_toggle(Message::ToggleOsm),
        ))
        .push(widget::text::caption(fl!("osm-basemap-caption")))
        .into()
}

fn key_icon_button(icon: &'static str, tip: String, message: Message) -> Element<'static, Message> {
    widget::tooltip::tooltip(
        widget::button::icon(widget::icon::from_name(icon))
            .on_press(message)
            .padding(8),
        widget::text::body(tip),
        widget::tooltip::Position::Bottom,
    )
    .gap(4)
    .into()
}

/// Copy the key in the field beside it. The field shows dots, so this is the
/// only way to read a saved key back out. The icon becomes a tick while the
/// row reports a copy, which keeps the row width and height fixed.
fn copy_key_button(copied: bool, message: Message) -> Element<'static, Message> {
    if copied {
        key_icon_button("object-select-symbolic", fl!("copied"), message)
    } else {
        key_icon_button("edit-copy-symbolic", fl!("copy-key"), message)
    }
}

fn zip_row(app: &AppModel) -> Element<'_, Message> {
    let spacing = cosmic::theme::spacing();
    let zip = widget::text_input(fl!("location-placeholder"), &app.zip_draft)
        .on_input(Message::ZipDraft)
        .on_submit(|_| Message::SaveZip);
    widget::Row::new()
        .spacing(spacing.space_xs)
        .push(zip)
        .push(widget::button::suggested(fl!("save-zip")).on_press(Message::SaveZip))
        .into()
}

fn stat_cell(label: String, value: String) -> Element<'static, Message> {
    let spacing = cosmic::theme::spacing();
    widget::Column::new()
        .spacing(spacing.space_xxxs)
        .push(widget::text::caption(label))
        .push(widget::text::heading(value))
        .width(Length::FillPortion(1))
        .into()
}

fn stat_row(
    left_label: String,
    left_value: String,
    right_label: String,
    right_value: String,
) -> Element<'static, Message> {
    widget::Row::new()
        .push(stat_cell(left_label, left_value))
        .push(stat_cell(right_label, right_value))
        .into()
}

fn wind_stat_cell(
    label: String,
    wind_kmh: f64,
    wind_direction: Option<f64>,
    fahrenheit: bool,
) -> Element<'static, Message> {
    let spacing = cosmic::theme::spacing();
    let text = format_wind_readout(wind_kmh, wind_direction, fahrenheit);
    let value: Element<'static, Message> = if let Some(direction) = wind_direction {
        widget::Row::new()
            .spacing(spacing.space_xxxs)
            .align_y(Alignment::Center)
            .push(wind_vane_icon(direction, 12.0))
            .push(widget::text::body(text))
            .into()
    } else {
        widget::text::body(text).into()
    };
    widget::Column::new()
        .spacing(spacing.space_xxxs)
        .width(Length::FillPortion(1))
        .push(widget::text::caption(label))
        .push(value)
        .into()
}

fn hour_wind_row(wind_direction: Option<f64>, text: String) -> Element<'static, Message> {
    let spacing = cosmic::theme::spacing();
    let mut row = widget::Row::new()
        .spacing(spacing.space_xxxs)
        .align_y(Alignment::Center);
    if let Some(direction) = wind_direction {
        row = row.push(wind_vane_icon(direction, 10.0));
    }
    row = row.push(widget::text::caption(text));
    widget::container(row)
        .height(Length::Fixed(HOUR_WIND_ROW_HEIGHT))
        .align_y(Alignment::Center)
        .width(Length::Fill)
        .into()
}

fn wind_vane_icon(direction_from: f64, size: f32) -> Element<'static, Message> {
    let rotation = wind_vane_rotation_degrees(direction_from);
    let svg = format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><g transform="rotate({rotation} 8 8)"><path d="M8 2 L8 13 M8 13 L5.5 10 M8 13 L10.5 10" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/></g></svg>"##
    );
    widget::svg(svg::Handle::from_memory(Cow::Owned(svg.into_bytes())))
        .width(Length::Fixed(size))
        .height(Length::Fixed(size))
        .symbolic(true)
        .into()
}

fn detail_wind_pair(
    label: String,
    wind_kmh: f64,
    wind_direction: Option<f64>,
    fahrenheit: bool,
) -> Element<'static, Message> {
    let spacing = cosmic::theme::spacing();
    let text = format_wind_readout(wind_kmh, wind_direction, fahrenheit);
    let value: Element<'static, Message> = if let Some(direction) = wind_direction {
        widget::Row::new()
            .spacing(spacing.space_xxxs)
            .align_y(Alignment::Center)
            .push(wind_vane_icon(direction, 12.0))
            .push(widget::text::body(text))
            .into()
    } else {
        widget::text::body(text).into()
    };
    widget::Row::new()
        .spacing(spacing.space_s)
        .align_y(Alignment::Center)
        .push(widget::text::caption(label).width(Length::Fixed(110.0)))
        .push(widget::container(value).width(Length::Fill))
        .into()
}

fn map_button(icon: &'static str, message: Message, tip: String) -> Element<'static, Message> {
    widget::tooltip::tooltip(
        widget::button::icon(widget::icon::from_name(icon))
            .on_press(message)
            .width(Length::Fixed(MAP_CONTROL_SIZE))
            .height(Length::Fixed(MAP_CONTROL_SIZE))
            .padding(8)
            .class(map_control_button_class(false)),
        widget::text::body(tip),
        widget::tooltip::Position::Left,
    )
    .gap(4)
    .into()
}

fn map_mode_button(label: String, tip: String, active: bool) -> Element<'static, Message> {
    let label = widget::container(widget::text::caption(label))
        .width(Length::Fill)
        .height(Length::Fill)
        .center_x(Length::Fill)
        .center_y(Length::Fill);
    widget::tooltip::tooltip(
        widget::button::custom(label)
            .on_press(Message::ToggleRadarMode)
            .width(Length::Fixed(MAP_CONTROL_SIZE))
            .height(Length::Fixed(MAP_CONTROL_SIZE))
            .padding(0)
            .class(map_control_button_class(active)),
        widget::text::body(tip),
        widget::tooltip::Position::Left,
    )
    .gap(4)
    .into()
}

fn map_control_button_class(accent: bool) -> cosmic::theme::Button {
    cosmic::theme::Button::Custom {
        active: Box::new(move |focused, theme| map_control_style(theme, focused, false, accent)),
        disabled: Box::new(move |theme| map_control_style(theme, false, true, accent)),
        hovered: Box::new(move |focused, theme| map_control_style(theme, focused, false, accent)),
        pressed: Box::new(move |focused, theme| map_control_style(theme, focused, false, accent)),
    }
}

fn map_control_style(
    theme: &cosmic::Theme,
    focused: bool,
    disabled: bool,
    accent: bool,
) -> cosmic::widget::button::Style {
    let cosmic = theme.cosmic();
    let surface = cosmic.background(false);
    let mut on = if accent {
        Color::from(cosmic.accent_color())
    } else {
        Color::from(surface.on)
    };
    if disabled {
        on.a *= 0.5;
    }
    let mut style = cosmic::widget::button::Style::new();
    style.background = Some(Color::TRANSPARENT.into());
    style.icon_color = Some(on);
    style.text_color = Some(on);
    style.border_radius = cosmic.corner_radii.radius_0.into();
    if focused {
        style.outline_width = 1.0;
        style.outline_color = cosmic.accent_color().into();
        style.border_width = 2.0;
        style.border_color = Color::TRANSPARENT;
    }
    style
}

fn map_placeholder(label: String, width: u32, height: u32) -> Element<'static, Message> {
    widget::container(widget::text::body(label))
        .width(Length::Fixed(width as f32))
        .height(Length::Fixed(height as f32))
        .center_x(Length::Fill)
        .center_y(Length::Fill)
        .into()
}

fn weather_icon(name: &str, size: f32) -> Element<'static, Message> {
    let svg = weather_icon_svg(name);
    widget::svg(svg::Handle::from_memory(Cow::Owned(svg.into_bytes())))
        .width(Length::Fixed(size))
        .height(Length::Fixed(size))
        .into()
}

fn weather_icon_svg(name: &str) -> String {
    let sleety = name.contains("freezing");
    let rainy = !sleety && (name.contains("rain") || name == "drizzle");
    let snowy = name.contains("snow");
    let storm = name == "thunder";
    let night = name.ends_with("-night");
    let cloudy = name == "overcast"
        || name == "fog"
        || name == "partly-cloudy"
        || name == "partly-cloudy-night"
        || rainy
        || sleety
        || snowy
        || storm;
    let sun = name == "clear" || name == "mainly-clear" || name == "partly-cloudy";
    let moon =
        name == "clear-night" || name == "mainly-clear-night" || name == "partly-cloudy-night";
    let mut parts =
        String::from(r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">"##);
    if sun {
        let (cx, cy) = if cloudy { (11, 12) } else { (16, 16) };
        parts.push_str(&format!(
            r##"<circle cx="{cx}" cy="{cy}" r="6" fill="#f5b942"/>"##
        ));
        if !cloudy {
            parts.push_str(
                r##"<g stroke="#f5b942" stroke-width="1.6" stroke-linecap="round"><path d="M16 4 v3 M16 25 v3 M4 16 h3 M25 16 h3 M7.5 7.5 l2 2 M22.5 22.5 l2 2 M24.5 7.5 l-2 2 M9.5 22.5 l-2 2"/></g>"##,
            );
        }
    }
    if moon {
        let path = if cloudy {
            "M14 7.5A5.5 5.5 0 1 0 14 18.5 4.5 4.5 0 1 1 14 7.5z"
        } else {
            "M20 8A7.5 7.5 0 1 0 20 23 6 6 0 1 1 20 8z"
        };
        parts.push_str(&format!(r##"<path d="{path}" fill="#cfd8e6"/>"##));
    }
    if cloudy {
        let fill = if name == "fog" {
            "#c5ccd4"
        } else if night {
            "#7a8ea3"
        } else {
            "#8aa0b8"
        };
        parts.push_str(&format!(
            r##"<path d="M10 22h13a5 5 0 0 0 .4-10 6.5 6.5 0 0 0-12.4-1.2A4.5 4.5 0 0 0 10 22z" fill="{fill}"/>"##
        ));
    }
    if rainy {
        parts.push_str(
            r##"<path d="M12 24 l-1.4 3 M17 24 l-1.4 3 M22 24 l-1.4 3" stroke="#5b8def" stroke-width="1.4" stroke-linecap="round"/>"##,
        );
    }
    if sleety {
        parts.push_str(
            r##"<path d="M13 24 l-1.4 3" stroke="#5b8def" stroke-width="1.4" stroke-linecap="round"/><path d="M20 24 v3 M18.8 25.2 h2.4" stroke="#d7e4f5" stroke-width="1.2" stroke-linecap="round"/>"##,
        );
    }
    if snowy {
        parts.push_str(
            r##"<path d="M13 24 v3 M17.5 24 v3 M22 24 v3 M11.8 25.2 h2.4 M16.3 25.2 h2.4 M20.8 25.2 h2.4" stroke="#d7e4f5" stroke-width="1.2" stroke-linecap="round"/>"##,
        );
    }
    if storm {
        parts.push_str(r##"<path d="M15 22 l-2 4 h3 l-2 4" fill="#f5b942"/>"##);
    }
    parts.push_str("</svg>");
    parts
}

/// Draws cached tiles at the live camera (Flat mode).
struct TileStage {
    plan: StagePlan,
    background: Color,
}

impl canvas::Program<Message, cosmic::Theme> for TileStage {
    type State = ();

    fn draw(
        &self,
        _state: &Self::State,
        renderer: &Renderer,
        _theme: &cosmic::Theme,
        bounds: Rectangle,
        _cursor: mouse::Cursor,
    ) -> Vec<Geometry> {
        let mut tiles = canvas::Frame::new(renderer, bounds.size());
        tiles.fill_rectangle(Point::ORIGIN, bounds.size(), self.background);
        for tile in self.plan.basemap.iter().chain(self.plan.radar.iter()) {
            draw_tile(&mut tiles, tile);
        }
        // iced wgpu draws every mesh before every image in a layer, across
        // geometries, so a vector pin sits under the tile images. Draw the pin
        // as an image after the tiles so it paints on top.
        draw_stage_pin(&mut tiles, self.plan.pin);
        vec![tiles.into_geometry()]
    }
}

fn draw_tile(frame: &mut canvas::Frame, tile: &DrawTile) {
    let filter = if tile.smooth {
        FilterMethod::Linear
    } else {
        FilterMethod::Nearest
    };
    let image = canvas::Image::new(&tile.handle).filter_method(filter);
    if let Some(clip) = tile.clip {
        frame.with_clip(clip, |frame| {
            frame.draw_image(tile.dest, image);
        });
    } else {
        frame.draw_image(tile.dest, image);
    }
}

/// Bounds of the pin image in stage CSS pixels, with the tip at the bottom center.
const PIN_WIDTH: f32 = 28.0;
const PIN_HEIGHT: f32 = 28.0;
const PIN_TIP_X: f32 = 14.0;
const PIN_TIP_Y: f32 = 26.0;

/// Red teardrop pin like the web canvas pin, with a white outline and hole.
fn stage_pin_handle() -> &'static cosmic::iced::widget::image::Handle {
    static PIN: std::sync::OnceLock<cosmic::iced::widget::image::Handle> =
        std::sync::OnceLock::new();
    PIN.get_or_init(build_pin_handle)
}

fn build_pin_handle() -> cosmic::iced::widget::image::Handle {
    const RES: u32 = 4;
    let width = (PIN_WIDTH * RES as f32) as u32;
    let height = (PIN_HEIGHT * RES as f32) as u32;
    let mut pixels = vec![0u8; (width * height * 4) as usize];
    for py in 0..height {
        for px in 0..width {
            let mut sum = [0u32; 4];
            let mut covered = 0u32;
            for sy in 0..2 {
                for sx in 0..2 {
                    let ix = (px as f32 + (sx as f32 + 0.5) / 2.0) / RES as f32 - PIN_TIP_X;
                    let iy = (py as f32 + (sy as f32 + 0.5) / 2.0) / RES as f32 - PIN_TIP_Y;
                    let hole = ix * ix + (iy + 13.0) * (iy + 13.0) <= 3.2 * 3.2;
                    let color: [u32; 4] = if hole {
                        [255, 255, 255, 255]
                    } else {
                        let distance = pin_signed_distance(ix, iy);
                        if distance <= 0.0 {
                            [225, 29, 72, 255]
                        } else if distance <= 2.0 {
                            [255, 255, 255, 255]
                        } else {
                            [0, 0, 0, 0]
                        }
                    };
                    if color[3] > 0 {
                        covered += 1;
                        for (slot, value) in sum.iter_mut().zip(color) {
                            *slot += value;
                        }
                    }
                }
            }
            let divisor = covered.max(1);
            let index = ((py * width + px) * 4) as usize;
            for channel in 0..3 {
                pixels[index + channel] = (sum[channel] / divisor) as u8;
            }
            pixels[index + 3] = (covered * 255 / 4) as u8;
        }
    }
    cosmic::iced::widget::image::Handle::from_rgba(width, height, pixels)
}

/// Signed distance to the teardrop: head circle at y = -13 with radius 8.5
/// and a tangent tip at the origin. Negative is inside.
fn pin_signed_distance(x: f32, y: f32) -> f32 {
    let circle = (x * x + (y + 13.0) * (y + 13.0)).sqrt() - 8.5;
    let triangle = triangle_signed_distance(x, y, [(0.0, 0.0), (6.43, -7.44), (-6.43, -7.44)]);
    circle.min(triangle)
}

fn triangle_signed_distance(x: f32, y: f32, vertices: [(f32, f32); 3]) -> f32 {
    let mut distance = f32::MAX;
    let mut inside = true;
    for index in 0..3 {
        let (ax, ay) = vertices[index];
        let (bx, by) = vertices[(index + 1) % 3];
        let (ex, ey) = (bx - ax, by - ay);
        let (px, py) = (x - ax, y - ay);
        if ex * py - ey * px > 0.0 {
            inside = false;
        }
        let length_sq = ex * ex + ey * ey;
        let t = if length_sq > 0.0 {
            ((px * ex + py * ey) / length_sq).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let (dx, dy) = (px - ex * t, py - ey * t);
        distance = distance.min((dx * dx + dy * dy).sqrt());
    }
    if inside { -distance } else { distance }
}

fn draw_stage_pin(frame: &mut canvas::Frame, pin: Point) {
    let bounds = Rectangle::new(
        Point::new(pin.x - PIN_TIP_X, pin.y - PIN_TIP_Y),
        Size::new(PIN_WIDTH, PIN_HEIGHT),
    );
    let image = canvas::Image::new(stage_pin_handle()).filter_method(FilterMethod::Linear);
    frame.draw_image(bounds, image);
}

/// Draws the last settled relief bitmap with the live pan/zoom affine.
struct RadarStage {
    handle: cosmic::iced::widget::image::Handle,
    transform: SnapshotTransform,
    settled_width: f32,
    settled_height: f32,
    /// The frame was composed below the display pixel ratio for a gesture.
    low_res: bool,
    background: Color,
}

impl canvas::Program<Message, cosmic::Theme> for RadarStage {
    type State = ();

    fn draw(
        &self,
        _state: &Self::State,
        renderer: &Renderer,
        _theme: &cosmic::Theme,
        bounds: Rectangle,
        _cursor: mouse::Cursor,
    ) -> Vec<Geometry> {
        let mut frame = canvas::Frame::new(renderer, bounds.size());
        frame.fill_rectangle(Point::ORIGIN, bounds.size(), self.background);
        let scale = self.transform.scale as f32;
        let tx = self.transform.tx as f32;
        let ty = self.transform.ty as f32;
        frame.with_save(|frame| {
            frame.translate(Vector::new(tx, ty));
            frame.scale(scale);
            let scaled = (self.transform.scale - 1.0).abs() > 0.001;
            let filter = if scaled || self.low_res {
                FilterMethod::Linear
            } else {
                FilterMethod::Nearest
            };
            frame.draw_image(
                Rectangle::new(
                    Point::ORIGIN,
                    Size::new(self.settled_width, self.settled_height),
                ),
                canvas::Image::new(&self.handle).filter_method(filter),
            );
        });
        vec![frame.into_geometry()]
    }
}

/// High/low range on a theme track. `left` and `width` are percentages from
/// [`range_placement`].
fn range_bar(left: f64, width: f64) -> Element<'static, Message> {
    let row = widget::Row::new()
        .align_y(Alignment::Center)
        .height(Length::Fixed(RANGE_BAR_HEIGHT))
        .push(range_gap(left))
        .push(
            widget::container(widget::space::horizontal())
                .width(range_span(width.max(3.0)))
                .height(Length::Fixed(RANGE_BAR_THICKNESS))
                .style(|theme| cosmic::widget::container::Style {
                    background: Some(accent_fill(theme).into()),
                    border: cosmic::iced::Border {
                        radius: (RANGE_BAR_THICKNESS / 2.0).into(),
                        ..Default::default()
                    },
                    ..Default::default()
                }),
        )
        .push(range_gap((100.0 - left - width).max(0.0)));
    widget::container(row)
        .width(Length::Fill)
        .style(|theme| cosmic::widget::container::Style {
            background: Some(component_fill(theme).into()),
            border: cosmic::iced::Border {
                radius: (RANGE_BAR_HEIGHT / 2.0).into(),
                ..Default::default()
            },
            ..Default::default()
        })
        .into()
}

fn range_gap(percent: f64) -> Element<'static, Message> {
    widget::space::horizontal()
        .width(range_span(percent))
        .into()
}

fn range_span(percent: f64) -> Length {
    let portion = percent.round().clamp(0.0, 100.0) as u16;
    if portion == 0 {
        Length::Fixed(0.0)
    } else {
        Length::FillPortion(portion)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app;

    fn theme_with_transparency(transparent: bool) -> cosmic::Theme {
        let mut theme = cosmic::Theme::dark();
        theme.transparent = transparent;
        theme
    }

    fn plate_background(style: &cosmic::widget::container::Style) -> Color {
        match style.background {
            Some(cosmic::iced::Background::Color(color)) => color,
            _ => panic!("plate fill should paint a solid color"),
        }
    }

    #[test]
    fn popup_shell_leaves_panel_fill_to_popup_container() {
        for transparent in [false, true] {
            let style = popup_shell_container_style(&theme_with_transparency(transparent));
            assert!(
                style.background.is_none(),
                "shell must not double-fill behind popup_container (transparent={transparent})"
            );
        }
    }

    #[test]
    fn popup_plate_fill_uses_theme_transparent_palette() {
        let frosted = theme_with_transparency(true);
        let opaque = theme_with_transparency(false);
        let frosted_plate = popup_plate_fill(&frosted);
        let opaque_plate = popup_plate_fill(&opaque);
        let expected_frosted = Color::from(frosted.cosmic().background(true).base);
        let expected_opaque = Color::from(opaque.cosmic().background(false).base);
        assert_eq!(plate_background(&frosted_plate), expected_frosted);
        assert_eq!(plate_background(&opaque_plate), expected_opaque);
        assert_ne!(
            plate_background(&frosted_plate),
            plate_background(&opaque_plate)
        );
    }

    /// Open Sans Regular 12px advance for `Cloudy` (no kerning), plus layout slack.
    const FORECAST_CONDITION_CLOUDY_ADVANCE_PX: f32 = 38.62;
    const FORECAST_CONDITION_CAPTION_MARGIN_PX: f32 = 0.5;
    /// Spacious-derived condition track (364px content); still clears `Cloudy` at 38.619px advance.
    const FORECAST_CONDITION_SPACIOUS_WIDTH_PX: f32 = 39.0;
    /// Open Sans Regular 14px body advance for the widest 10-day day label.
    const FORECAST_DAY_LABEL_MAX_WIDTH_PX: f32 = 49.335;
    /// Open Sans Regular 14px body advance for the widest high temperature label.
    const FORECAST_HIGH_TEMP_MAX_WIDTH_PX: f32 = 30.010;
    /// Open Sans Regular 12px advance for the widest day wind strip label.
    const FORECAST_DAY_WIND_STRIP_MAX_WIDTH_PX: f32 = 48.105;
    /// Open Sans Regular 12px advance for `100%` precip probability captions.
    const FORECAST_POP_MAX_WIDTH_PX: f32 = 30.463;

    fn forecast_row_fixed_budget(condition_width: f32, space_xxxs: f32, button_pad_x: f32) -> f32 {
        forecast_row_fixed_columns_without_condition()
            + condition_width
            + FORECAST_ROW_COLUMN_GAP_COUNT * space_xxxs
            + button_pad_x * 2.0
    }

    fn place(city: &str, state: &str, state_abbreviation: &str) -> Place {
        Place {
            zip: String::new(),
            city: city.into(),
            state: state.into(),
            state_abbreviation: state_abbreviation.into(),
            latitude: 0.0,
            longitude: 0.0,
        }
    }

    #[test]
    fn place_title_prefers_abbreviation_when_full_state_empty() {
        assert_eq!(place_title(&place("Mahtomedi", "", "MN")), "Mahtomedi, MN");
    }

    #[test]
    fn place_title_prefers_abbreviation_over_full_state() {
        assert_eq!(
            place_title(&place("Eureka", "California", "CA")),
            "Eureka, CA"
        );
    }

    #[test]
    fn place_title_falls_back_to_full_state() {
        assert_eq!(
            place_title(&place("Eureka", "California", "")),
            "Eureka, California"
        );
    }

    #[test]
    fn forecast_tab_scroll_content_width_reserves_embedded_scrollbar() {
        use cosmic::cosmic_theme::{Density, Spacing};

        for (density, expected_content) in [
            (Density::Compact, 420.0),
            (Density::Standard, 400.0),
            (Density::Spacious, 364.0),
        ] {
            let spacing: Spacing = density.into();
            let content = forecast_tab_scroll_content_width(
                app::POPUP_WIDTH,
                spacing.space_l as f32,
                spacing.space_xxs as f32,
            );
            assert_eq!(
                content, expected_content,
                "{density:?}: scroll content width must reserve an embedded 8px scroller plus `space_xxs`"
            );
        }

        let spacious: Spacing = Density::Spacious.into();
        let spacious_content = forecast_tab_scroll_content_width(
            app::POPUP_WIDTH,
            spacious.space_l as f32,
            spacious.space_xxs as f32,
        );
        let legacy_flat_reserve_content = app::POPUP_WIDTH - spacious.space_l as f32 * 2.0 - 16.0;
        assert!(
            legacy_flat_reserve_content > spacious_content,
            "a flat 16px scrollbar reserve overstates usable width on Spacious ({legacy_flat_reserve_content}px vs {spacious_content}px)"
        );
        assert_eq!(
            legacy_flat_reserve_content - spacious_content,
            4.0,
            "Spacious `space_xxs` is 12px, so embedded reserve should be 4px wider than a legacy 16px guess"
        );
    }

    fn forecast_row_label_columns_fit_widest_glyphs() {
        const {
            assert!(
                FORECAST_ROW_DAY_COL >= FORECAST_DAY_LABEL_MAX_WIDTH_PX,
                "day column must fit `Mon 06` and `Wed 06` on one 14px body line"
            );
            assert!(
                FORECAST_ROW_HIGH_TEMP_COL >= FORECAST_HIGH_TEMP_MAX_WIDTH_PX,
                "high column must fit `100°` and `-40°` on one 14px body line"
            );
            assert!(
                FORECAST_ROW_POP_COL >= FORECAST_POP_MAX_WIDTH_PX,
                "precip column must fit `100%` on one 12px caption line"
            );
        }
    }

    #[test]
    fn forecast_row_day_and_high_columns_fit_widest_labels() {
        forecast_row_label_columns_fit_widest_glyphs();
    }

    #[test]
    fn forecast_row_fixed_budget_fits_forecast_tab() {
        use cosmic::cosmic_theme::{Density, Spacing};

        forecast_row_label_columns_fit_widest_glyphs();
        for density in [Density::Compact, Density::Standard, Density::Spacious] {
            let spacing: Spacing = density.into();
            let space_xxs = spacing.space_xxs as f32;
            let space_xxxs = spacing.space_xxxs as f32;
            let space_xs = spacing.space_xs as f32;
            let content = forecast_tab_scroll_content_width(
                app::POPUP_WIDTH,
                spacing.space_l as f32,
                space_xxs,
            );
            let condition_width = forecast_condition_column_width(content, space_xxxs, space_xs);
            assert!(
                condition_width >= FORECAST_CONDITION_CLOUDY_ADVANCE_PX,
                "{density:?}: {condition_width}px condition column is narrower than {}px `Cloudy` advance at 12px",
                FORECAST_CONDITION_CLOUDY_ADVANCE_PX
            );
            if matches!(density, Density::Spacious) {
                assert!(
                    (condition_width - FORECAST_CONDITION_SPACIOUS_WIDTH_PX).abs() < 0.01,
                    "Spacious: condition column should be {FORECAST_CONDITION_SPACIOUS_WIDTH_PX}px with {FORECAST_CONDITION_CAPTION_MARGIN_PX}px slack above `Cloudy` advance"
                );
            }
            let wind_caption_room = FORECAST_ROW_WIND_COL - 10.0 - spacing.space_xxxs as f32;
            assert!(
                wind_caption_room >= FORECAST_DAY_WIND_STRIP_MAX_WIDTH_PX,
                "{density:?}: {wind_caption_room}px wind caption room is narrower than `15 WNW` at 12px"
            );
            let budget = forecast_row_fixed_budget(condition_width, space_xxxs, space_xs);
            assert!(
                budget + MIN_FORECAST_RANGE_BAR_WIDTH <= content,
                "{density:?}: fixed row budget {budget}px leaves less than {}px for the range bar in {content}px content",
                MIN_FORECAST_RANGE_BAR_WIDTH
            );
            if space_xxs > 8.0 {
                let legacy_content = app::POPUP_WIDTH - spacing.space_l as f32 * 2.0 - 16.0;
                assert!(
                    legacy_content > content,
                    "{density:?}: reverting scrollbar reserve to 16px overstates usable scroll width"
                );
            }
        }
    }
}
