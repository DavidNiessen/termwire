// SPDX-License-Identifier: GPL-3.0-or-later
//! Where the quick terminal goes on a screen, and how dragging moves and resizes it.
//!
//! Everything here works on a screen's *work area* (the screen without the menu bar, taskbar or
//! docks) in physical pixels, as the OS reports it, plus the screen's scale factor. The window
//! always lies wholly inside one work area: it can never be moved, sized or restored (after a
//! screen was unplugged, its resolution or scaling changed) so that a part of it, its grab bar
//! included, is off screen.
//!
//! Where the user left it is kept in logical pixels relative to the work area ([`Placement`]),
//! so it means the same after a change of scaling, and maps proportionally onto another screen
//! or resolution.

use serde::{Deserialize, Serialize};
use specta::Type;

/// A rectangle in physical pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

impl Rect {
    /// Whether the point lies inside.
    pub fn contains(&self, x: f64, y: f64) -> bool {
        x >= f64::from(self.x)
            && y >= f64::from(self.y)
            && x < self.right() as f64
            && y < self.bottom() as f64
    }

    /// Whether `other` lies wholly inside.
    #[cfg(test)]
    pub fn encloses(&self, other: &Self) -> bool {
        other.x >= self.x
            && other.y >= self.y
            && other.right() <= self.right()
            && other.bottom() <= self.bottom()
    }

    pub fn right(&self) -> i64 {
        i64::from(self.x) + i64::from(self.width)
    }

    pub fn bottom(&self) -> i64 {
        i64::from(self.y) + i64::from(self.height)
    }

    /// Squared distance from the point to the rectangle (0 inside).
    fn distance2(&self, x: f64, y: f64) -> f64 {
        let dx = (f64::from(self.x) - x)
            .max(x - self.right() as f64)
            .max(0.0);
        let dy = (f64::from(self.y) - y)
            .max(y - self.bottom() as f64)
            .max(0.0);
        dx * dx + dy * dy
    }
}

/// How far apart (in physical pixels, on any side) two rectangles may be and still be the same
/// place: the OS may round a position or size it was given.
const NEAR: i64 = 4;

/// Whether two rectangles are the same place but for rounding.
pub fn near(a: &Rect, b: &Rect) -> bool {
    (i64::from(a.x) - i64::from(b.x)).abs() <= NEAR
        && (i64::from(a.y) - i64::from(b.y)).abs() <= NEAR
        && (a.right() - b.right()).abs() <= NEAR
        && (a.bottom() - b.bottom()).abs() <= NEAR
}

/// A screen: its work area (physical pixels) and its scale factor.
#[derive(Debug, Clone, PartialEq)]
pub struct Screen {
    /// The OS's name for it, to find it again (none where the OS gives none).
    pub name: Option<String>,
    pub work: Rect,
    pub scale: f64,
}

impl Screen {
    fn scale(&self) -> f64 {
        if self.scale.is_finite() && self.scale > 0.0 {
            self.scale
        } else {
            1.0
        }
    }

    /// The smallest size the quick terminal may have here (physical; the work area's size if
    /// the screen is smaller).
    pub fn min_size(&self) -> (u32, u32) {
        let s = self.scale();
        (
            to_px(MIN_WIDTH * s).min(self.work.width).max(1),
            to_px(MIN_HEIGHT * s).min(self.work.height).max(1),
        )
    }
}

/// Smallest size of the quick terminal, in logical pixels (unless the screen is smaller).
pub const MIN_WIDTH: f64 = 420.0;
pub const MIN_HEIGHT: f64 = 200.0;
/// The size a quick terminal that was never moved or sized takes: a share of the work area,
/// within these bounds (logical pixels).
const DEFAULT_SHARE: (f64, f64) = (0.6, 0.5);
const DEFAULT_MAX: (f64, f64) = (1280.0, 760.0);

fn to_px(v: f64) -> u32 {
    if v.is_finite() && v > 0.0 {
        // Saturates: an absurd value cannot wrap around.
        v.round().min(f64::from(u32::MAX)) as u32
    } else {
        0
    }
}

fn to_coord(v: f64) -> i32 {
    if v.is_finite() {
        v.round().clamp(f64::from(i32::MIN), f64::from(i32::MAX)) as i32
    } else {
        0
    }
}

/// The screen a point is on, or else the nearest one (a point between screens, or on one that
/// was just unplugged). None only without screens.
pub fn screen_at(screens: &[Screen], x: f64, y: f64) -> Option<&Screen> {
    screens.iter().find(|s| s.work.contains(x, y)).or_else(|| {
        screens
            .iter()
            .min_by(|a, b| a.work.distance2(x, y).total_cmp(&b.work.distance2(x, y)))
    })
}

/// The screen holding the larger part of `rect` (where the OS considers a window to be), or the
/// one nearest its centre.
pub fn screen_of<'a>(screens: &'a [Screen], rect: &Rect) -> Option<&'a Screen> {
    let overlap = |s: &Screen| -> i64 {
        let w = s.work.right().min(rect.right()) - i64::from(s.work.x.max(rect.x));
        let h = s.work.bottom().min(rect.bottom()) - i64::from(s.work.y.max(rect.y));
        w.max(0) * h.max(0)
    };
    let best = screens.iter().max_by_key(|s| overlap(s));
    match best {
        Some(s) if overlap(s) > 0 => Some(s),
        _ => {
            let cx = f64::from(rect.x) + f64::from(rect.width) / 2.0;
            let cy = f64::from(rect.y) + f64::from(rect.height) / 2.0;
            screen_at(screens, cx, cy)
        }
    }
}

/// Brings `rect` wholly into the screen's work area: no smaller than the minimum size, no
/// larger than the work area, and moved (not shrunk) back in where it sticks out.
pub fn fit(rect: Rect, screen: &Screen) -> Rect {
    let work = screen.work;
    let (min_w, min_h) = screen.min_size();
    let width = rect.width.clamp(min_w, work.width.max(min_w));
    let height = rect.height.clamp(min_h, work.height.max(min_h));
    let clamp_axis = |pos: i32, size: u32, start: i32, total: u32| -> i32 {
        let max = i64::from(start) + i64::from(total) - i64::from(size);
        let max = i32::try_from(max.max(i64::from(start))).unwrap_or(start);
        pos.clamp(start, max)
    };
    Rect {
        x: clamp_axis(rect.x, width, work.x, work.width),
        y: clamp_axis(rect.y, height, work.y, work.height),
        width,
        height,
    }
}

/// Where a quick terminal that was never moved or sized goes: centred on the work area.
pub fn default_rect(screen: &Screen) -> Rect {
    let s = screen.scale();
    let work = screen.work;
    let logical = |total: u32, share: f64, max: f64| (f64::from(total) / s * share).min(max) * s;
    let width = to_px(logical(work.width, DEFAULT_SHARE.0, DEFAULT_MAX.0));
    let height = to_px(logical(work.height, DEFAULT_SHARE.1, DEFAULT_MAX.1));
    fit(centred(work, width, height), screen)
}

fn centred(work: Rect, width: u32, height: u32) -> Rect {
    let offset = |total: u32, size: u32| (i64::from(total) - i64::from(size)) / 2;
    Rect {
        x: i32::try_from(i64::from(work.x) + offset(work.width, width)).unwrap_or(work.x),
        y: i32::try_from(i64::from(work.y) + offset(work.height, height)).unwrap_or(work.y),
        width,
        height,
    }
}

/// Where the user left the quick terminal, kept between runs: logical pixels relative to the
/// work area of the screen it was on.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Placement {
    /// The screen's name (none where the OS gives none, or where windows cannot be placed).
    #[serde(default)]
    pub screen: Option<String>,
    /// The work area's size then, to map the position onto another screen or resolution.
    pub work_width: f64,
    pub work_height: f64,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Placement {
    /// Records `rect` on `screen`.
    pub fn of(rect: &Rect, screen: &Screen) -> Self {
        let s = screen.scale();
        Self {
            screen: screen.name.clone(),
            work_width: f64::from(screen.work.width) / s,
            work_height: f64::from(screen.work.height) / s,
            x: f64::from(rect.x - screen.work.x) / s,
            y: f64::from(rect.y - screen.work.y) / s,
            width: f64::from(rect.width) / s,
            height: f64::from(rect.height) / s,
        }
    }

    /// Whether every number is usable (a hand-edited file may hold anything).
    pub fn is_valid(&self) -> bool {
        [
            self.work_width,
            self.work_height,
            self.x,
            self.y,
            self.width,
            self.height,
        ]
        .iter()
        .all(|v| v.is_finite() && v.abs() < 1e7)
            && self.work_width > 0.0
            && self.work_height > 0.0
            && self.width > 0.0
            && self.height > 0.0
    }

    /// The rectangle on `screen`: the same size in logical pixels; at the same place on the
    /// same work area, else with its centre at the same share of the new one. Always wholly
    /// inside the work area.
    pub fn restore(&self, screen: &Screen) -> Rect {
        if !self.is_valid() {
            return default_rect(screen);
        }
        let s = screen.scale();
        let work_w = f64::from(screen.work.width) / s;
        let work_h = f64::from(screen.work.height) / s;
        let same =
            (work_w - self.work_width).abs() < 0.5 && (work_h - self.work_height).abs() < 0.5;
        let (x, y) = if same {
            (self.x, self.y)
        } else {
            let cx = (self.x + self.width / 2.0) / self.work_width;
            let cy = (self.y + self.height / 2.0) / self.work_height;
            (
                cx * work_w - self.width / 2.0,
                cy * work_h - self.height / 2.0,
            )
        };
        fit(
            Rect {
                x: to_coord(f64::from(screen.work.x) + x * s),
                y: to_coord(f64::from(screen.work.y) + y * s),
                width: to_px(self.width * s),
                height: to_px(self.height * s),
            },
            screen,
        )
    }
}

/// What a drag on the quick terminal does: move it (its grab bar), or resize it from an edge
/// or corner.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Grip {
    Move,
    North,
    South,
    East,
    West,
    NorthEast,
    NorthWest,
    SouthEast,
    SouthWest,
}

impl Grip {
    /// Which edges follow the pointer: (left, top, right, bottom).
    fn edges(self) -> (bool, bool, bool, bool) {
        match self {
            Self::Move => (false, false, false, false),
            Self::North => (false, true, false, false),
            Self::South => (false, false, false, true),
            Self::East => (false, false, true, false),
            Self::West => (true, false, false, false),
            Self::NorthEast => (false, true, true, false),
            Self::NorthWest => (true, true, false, false),
            Self::SouthEast => (false, false, true, true),
            Self::SouthWest => (true, false, false, true),
        }
    }
}

/// A drag in progress: the window and the pointer when it began.
#[derive(Debug, Clone, PartialEq)]
pub struct Drag {
    pub grip: Grip,
    pub start: Rect,
    pub scale: f64,
    pub pointer: (f64, f64),
}

impl Drag {
    pub fn new(grip: Grip, start: Rect, scale: f64, pointer: (f64, f64)) -> Self {
        Self {
            grip,
            start,
            scale: if scale.is_finite() && scale > 0.0 {
                scale
            } else {
                1.0
            },
            pointer,
        }
    }

    /// The window's rectangle with the pointer at `pointer`, wholly on a screen.
    pub fn at(&self, screens: &[Screen], pointer: (f64, f64)) -> Option<Rect> {
        if self.grip == Grip::Move {
            return self.moved(screens, pointer);
        }
        // Resizing stays on the screen the window is on.
        let screen = screen_of(screens, &self.start)?;
        Some(self.resized(screen, pointer))
    }

    /// Moving: the window follows the pointer onto the screen under it, keeping its logical
    /// size (so it is as large again on a screen with other scaling) and the spot it was
    /// grabbed at under the pointer.
    fn moved(&self, screens: &[Screen], (px, py): (f64, f64)) -> Option<Rect> {
        let screen = screen_at(screens, px, py)?;
        let ratio = screen.scale() / self.scale;
        let width = f64::from(self.start.width) * ratio;
        let height = f64::from(self.start.height) * ratio;
        // Where in the window it was grabbed, as a share of its size.
        let share = |p: f64, start: i32, size: u32| {
            if size == 0 {
                0.0
            } else {
                ((p - f64::from(start)) / f64::from(size)).clamp(0.0, 1.0)
            }
        };
        let fx = share(self.pointer.0, self.start.x, self.start.width);
        let fy = share(self.pointer.1, self.start.y, self.start.height);
        Some(fit(
            Rect {
                x: to_coord(px - fx * width),
                y: to_coord(py - fy * height),
                width: to_px(width),
                height: to_px(height),
            },
            screen,
        ))
    }

    /// Resizing: the edges being dragged follow the pointer, inside the work area and no
    /// closer together than the minimum size; the other edges stay.
    fn resized(&self, screen: &Screen, (px, py): (f64, f64)) -> Rect {
        let start = fit(self.start, screen);
        let work = screen.work;
        let (min_w, min_h) = screen.min_size();
        let (left, top, right, bottom) = self.grip.edges();
        let dx = to_coord(px - self.pointer.0);
        let dy = to_coord(py - self.pointer.1);
        let mut l = i64::from(start.x);
        let mut t = i64::from(start.y);
        let mut r = start.right();
        let mut b = start.bottom();
        if left {
            l = (l + i64::from(dx)).clamp(i64::from(work.x), r - i64::from(min_w));
        }
        if right {
            r = (r + i64::from(dx)).clamp(l + i64::from(min_w), work.right());
        }
        if top {
            t = (t + i64::from(dy)).clamp(i64::from(work.y), b - i64::from(min_h));
        }
        if bottom {
            b = (b + i64::from(dy)).clamp(t + i64::from(min_h), work.bottom());
        }
        fit(
            Rect {
                x: i32::try_from(l).unwrap_or(work.x),
                y: i32::try_from(t).unwrap_or(work.y),
                width: u32::try_from(r - l).unwrap_or(min_w),
                height: u32::try_from(b - t).unwrap_or(min_h),
            },
            screen,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn screen(name: &str, x: i32, y: i32, width: u32, height: u32, scale: f64) -> Screen {
        Screen {
            name: Some(name.into()),
            work: Rect {
                x,
                y,
                width,
                height,
            },
            scale,
        }
    }

    /// A 1920×1080 screen with a 48 px taskbar at the bottom.
    fn main() -> Screen {
        screen("main", 0, 0, 1920, 1032, 1.0)
    }

    /// A 4K screen at 150 % to the right of it.
    fn right() -> Screen {
        screen("right", 1920, 0, 3840, 2112, 1.5)
    }

    /// A screen to the left of the main one, a little higher up.
    fn left() -> Screen {
        screen("left", -2560, -200, 2560, 1400, 1.0)
    }

    fn rect(x: i32, y: i32, width: u32, height: u32) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn a_new_quick_terminal_is_centred() {
        let r = default_rect(&main());
        assert_eq!(r, rect(384, 258, 1152, 516));
        assert_eq!(r.x * 2 + r.width as i32, 1920);
        assert_eq!(r.y * 2 + r.height as i32, 1032);
        // Logical bounds: the same size on a 150 % screen, in physical pixels.
        let r = default_rect(&right());
        assert_eq!((r.width, r.height), (1920, 1056));
        assert_eq!(r.x - 1920, (3840 - 1920) / 2);
        // Wide screens do not get an absurdly wide terminal.
        let wide = screen("wide", 0, 0, 5120, 1400, 1.0);
        assert_eq!(default_rect(&wide).width, 1280);
        // Negative origins.
        let r = default_rect(&left());
        assert!(left().work.encloses(&r));
        assert_eq!(r.x + r.width as i32 / 2, -1280);
    }

    #[test]
    fn fitting_keeps_it_wholly_on_the_work_area() {
        let s = main();
        // Off the right edge: moved back, not shrunk.
        assert_eq!(
            fit(rect(1500, 100, 800, 400), &s),
            rect(1120, 100, 800, 400)
        );
        // Above and left of the screen.
        assert_eq!(fit(rect(-300, -50, 800, 400), &s), rect(0, 0, 800, 400));
        // Larger than the screen: the work area.
        assert_eq!(fit(rect(-10, -10, 5000, 5000), &s), s.work);
        // Smaller than the minimum.
        assert_eq!(fit(rect(10, 10, 10, 10), &s), rect(10, 10, 420, 200));
        // A screen smaller than the minimum: the whole work area.
        let tiny = screen("tiny", 0, 0, 300, 150, 1.0);
        assert_eq!(fit(rect(50, 50, 10, 10), &tiny), tiny.work);
        // Absurd values saturate instead of wrapping.
        let r = fit(rect(i32::MAX, i32::MIN, u32::MAX, u32::MAX), &s);
        assert_eq!(r, s.work);
    }

    #[test]
    fn the_screen_is_found_by_point_or_nearest() {
        let screens = [main(), right(), left()];
        assert_eq!(
            screen_at(&screens, 10.0, 10.0)
                .expect("a screen")
                .name
                .as_deref(),
            Some("main")
        );
        assert_eq!(
            screen_at(&screens, 2000.0, 10.0)
                .expect("a screen")
                .name
                .as_deref(),
            Some("right")
        );
        assert_eq!(
            screen_at(&screens, -1.0, 0.0)
                .expect("a screen")
                .name
                .as_deref(),
            Some("left")
        );
        // On the main screen's taskbar (outside every work area): the main screen.
        assert_eq!(
            screen_at(&screens, 500.0, 1060.0)
                .expect("a screen")
                .name
                .as_deref(),
            Some("main")
        );
        assert!(screen_at(&[], 0.0, 0.0).is_none());
        // A window straddling two screens belongs to the one with more of it.
        let r = rect(1700, 100, 800, 400);
        assert_eq!(
            screen_of(&screens, &r).expect("a screen").name.as_deref(),
            Some("right")
        );
        // A window on no screen (it was unplugged): the nearest.
        let r = rect(9000, 100, 800, 400);
        assert_eq!(
            screen_of(&screens, &r).expect("a screen").name.as_deref(),
            Some("right")
        );
    }

    #[test]
    fn placements_come_back_where_they_were_left() {
        let s = right();
        let r = rect(2100, 300, 1500, 900);
        let p = Placement::of(&r, &s);
        assert_eq!(p.screen.as_deref(), Some("right"));
        assert_eq!((p.x, p.y, p.width, p.height), (120.0, 200.0, 1000.0, 600.0));
        assert_eq!(p.restore(&s), r);
        // The same logical size on a screen with other scaling.
        let back = p.restore(&screen("right", 1920, 0, 2560, 1408, 1.0));
        assert_eq!((back.width, back.height), (1000, 600));
        assert_eq!(
            p,
            serde_json::from_str(&serde_json::to_string(&p).expect("serializes")).expect("parses")
        );
    }

    #[test]
    fn placements_map_onto_other_screens_and_never_off_them() {
        let p = Placement::of(&rect(1100, 400, 600, 400), &main());
        // A smaller screen: the centre stays at the same share, the window wholly on it.
        let small = screen("small", 0, 0, 1280, 688, 1.0);
        let r = p.restore(&small);
        assert!(small.work.encloses(&r));
        assert_eq!((r.width, r.height), (600, 400));
        assert_eq!(r.x + 300, (1400.0 / 1920.0 * 1280.0_f64).round() as i32);
        assert_eq!(r.y + 200, (600.0 / 1032.0 * 688.0_f64).round() as i32);
        // Where the centre's share would leave it sticking out, it is pushed back in.
        let p = Placement::of(&rect(1300, 600, 600, 400), &main());
        let r = p.restore(&small);
        assert_eq!((r.x, r.right(), r.bottom()), (680, 1280, 688));
        // A screen smaller than the window: as large as the work area.
        let tiny = screen("tiny", 100, 100, 500, 300, 1.0);
        assert_eq!(p.restore(&tiny), tiny.work);
        // Broken files fall back to the centred default.
        let broken = Placement {
            width: f64::NAN,
            ..p.clone()
        };
        assert_eq!(broken.restore(&main()), default_rect(&main()));
        let zero = Placement {
            work_width: 0.0,
            ..p
        };
        assert_eq!(zero.restore(&main()), default_rect(&main()));
    }

    #[test]
    fn moving_follows_the_pointer_and_stays_on_screen() {
        let screens = [main(), right(), left()];
        let start = rect(400, 200, 800, 400);
        // Grabbed at the grab bar's middle.
        let drag = Drag::new(Grip::Move, start, 1.0, (800.0, 210.0));
        assert_eq!(
            drag.at(&screens, (900.0, 310.0)),
            Some(rect(500, 300, 800, 400))
        );
        // Pulled down past the taskbar: it stops at the work area's bottom.
        assert_eq!(
            drag.at(&screens, (900.0, 1075.0)),
            Some(rect(500, 632, 800, 400))
        );
        // Pulled up past the top: the grab bar stays on screen.
        assert_eq!(
            drag.at(&screens, (900.0, -500.0)),
            Some(rect(500, 0, 800, 400))
        );
        // Onto the 150 % screen: 1.5 times the pixels, grabbed at the same spot.
        let r = drag.at(&screens, (3000.0, 600.0)).expect("a screen");
        assert_eq!((r.width, r.height), (1200, 600));
        assert_eq!((r.x, r.y), (3000 - 600, 600 - 15));
        // Across to the left screen (which reaches higher up) and past its far edge.
        let r = drag.at(&screens, (-2600.0, 0.0)).expect("a screen");
        assert_eq!(r, rect(-2560, -10, 800, 400));
        let r = drag.at(&screens, (-2000.0, -900.0)).expect("a screen");
        assert_eq!(r, rect(-2400, -200, 800, 400));
    }

    #[test]
    fn resizing_moves_only_the_dragged_edges() {
        let screens = [main(), right()];
        let start = rect(400, 200, 800, 400);
        let at = |grip, to| {
            Drag::new(grip, start, 1.0, (0.0, 0.0))
                .at(&screens, to)
                .expect("a screen")
        };
        assert_eq!(at(Grip::East, (100.0, 50.0)), rect(400, 200, 900, 400));
        assert_eq!(at(Grip::South, (100.0, 50.0)), rect(400, 200, 800, 450));
        assert_eq!(at(Grip::West, (-100.0, 0.0)), rect(300, 200, 900, 400));
        assert_eq!(at(Grip::North, (0.0, -100.0)), rect(400, 100, 800, 500));
        assert_eq!(at(Grip::SouthEast, (10.0, 20.0)), rect(400, 200, 810, 420));
        assert_eq!(at(Grip::NorthWest, (10.0, 20.0)), rect(410, 220, 790, 380));
        // Not past the work area, and not onto the next screen.
        assert_eq!(at(Grip::East, (5000.0, 0.0)), rect(400, 200, 1520, 400));
        assert_eq!(
            at(Grip::NorthWest, (-5000.0, -5000.0)),
            rect(0, 0, 1200, 600)
        );
        assert_eq!(at(Grip::South, (0.0, 5000.0)), rect(400, 200, 800, 832));
        // Not below the minimum size: the other edge does not move.
        assert_eq!(at(Grip::West, (5000.0, 0.0)), rect(780, 200, 420, 400));
        assert_eq!(at(Grip::North, (0.0, 5000.0)), rect(400, 400, 800, 200));
        assert_eq!(
            at(Grip::NorthEast, (-5000.0, 5000.0)),
            rect(400, 400, 420, 200)
        );
    }

    #[test]
    fn rounding_is_not_a_move() {
        let a = rect(100, 100, 800, 400);
        assert!(near(&a, &rect(102, 99, 799, 403)));
        assert!(!near(&a, &rect(110, 100, 800, 400)));
        assert!(!near(&a, &rect(100, 100, 800, 300)));
    }

    #[test]
    fn minimum_size_scales_with_the_screen() {
        assert_eq!(main().min_size(), (420, 200));
        assert_eq!(right().min_size(), (630, 300));
        let broken = Screen {
            scale: f64::NAN,
            ..main()
        };
        assert_eq!(broken.min_size(), (420, 200));
    }
}
