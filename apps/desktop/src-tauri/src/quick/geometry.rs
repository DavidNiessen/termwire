// SPDX-License-Identifier: GPL-3.0-or-later
//! Where the quick terminal goes on a screen: along one edge of its work area (the screen
//! without the menu bar, taskbar or docks), as deep as the chosen share of it.

use super::QuickTerminalEdge;

/// A rectangle in physical pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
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
            && x < f64::from(self.x) + f64::from(self.width)
            && y < f64::from(self.y) + f64::from(self.height)
    }
}

/// Smallest depth of the quick terminal, in physical pixels (unless the screen is smaller).
pub const MIN_DEPTH: u32 = 160;

/// The quick terminal's rectangle on a work area: along `edge`, `percent` of the work area
/// deep (brought into [`super::SIZE_RANGE`]), across its whole width or height.
pub fn place(work: Rect, edge: QuickTerminalEdge, percent: u8) -> Rect {
    let percent = percent.clamp(*super::SIZE_RANGE.start(), *super::SIZE_RANGE.end());
    let share = |total: u32| -> u32 {
        let depth = u32::try_from(u64::from(total) * u64::from(percent) / 100).unwrap_or(total);
        depth.max(MIN_DEPTH.min(total)).max(1)
    };
    let offset = |total: u32, depth: u32| i32::try_from(total - depth).unwrap_or(0);
    match edge {
        QuickTerminalEdge::Top => Rect {
            height: share(work.height),
            ..work
        },
        QuickTerminalEdge::Bottom => {
            let height = share(work.height);
            Rect {
                y: work.y.saturating_add(offset(work.height, height)),
                height,
                ..work
            }
        }
        QuickTerminalEdge::Left => Rect {
            width: share(work.width),
            ..work
        },
        QuickTerminalEdge::Right => {
            let width = share(work.width);
            Rect {
                x: work.x.saturating_add(offset(work.width, width)),
                width,
                ..work
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const WORK: Rect = Rect {
        x: 0,
        y: 25,
        width: 1920,
        height: 1055,
    };

    #[test]
    fn hangs_from_each_edge() {
        assert_eq!(
            place(WORK, QuickTerminalEdge::Top, 40),
            Rect {
                x: 0,
                y: 25,
                width: 1920,
                height: 422
            }
        );
        assert_eq!(
            place(WORK, QuickTerminalEdge::Bottom, 40),
            Rect {
                x: 0,
                y: 25 + 1055 - 422,
                width: 1920,
                height: 422
            }
        );
        assert_eq!(
            place(WORK, QuickTerminalEdge::Left, 50),
            Rect {
                x: 0,
                y: 25,
                width: 960,
                height: 1055
            }
        );
        assert_eq!(
            place(WORK, QuickTerminalEdge::Right, 25),
            Rect {
                x: 1440,
                y: 25,
                width: 480,
                height: 1055
            }
        );
    }

    #[test]
    fn size_is_brought_into_range() {
        assert_eq!(place(WORK, QuickTerminalEdge::Top, 0).height, 211);
        assert_eq!(place(WORK, QuickTerminalEdge::Top, 255), WORK);
    }

    #[test]
    fn screens_to_the_left_or_above_have_negative_origins() {
        let left = Rect {
            x: -2560,
            y: -200,
            width: 2560,
            height: 1440,
        };
        let r = place(left, QuickTerminalEdge::Right, 30);
        assert_eq!((r.x, r.y, r.width, r.height), (-768, -200, 768, 1440));
        assert!(left.contains(-1.0, 0.0));
        assert!(!left.contains(0.0, 0.0));
    }

    #[test]
    fn tiny_screens_keep_a_usable_depth() {
        let small = Rect {
            x: 0,
            y: 0,
            width: 640,
            height: 300,
        };
        assert_eq!(place(small, QuickTerminalEdge::Top, 20).height, MIN_DEPTH);
        let tiny = Rect {
            x: 0,
            y: 0,
            width: 100,
            height: 100,
        };
        assert_eq!(place(tiny, QuickTerminalEdge::Bottom, 20), tiny);
    }
}
