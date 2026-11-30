//! The reading goal (embre, 30 November): how many books and audiobooks to
//! finish in a day, week, month or year. One row, synced, so every device
//! shows the same goal. Progress comes from when books were finished, which
//! the library keeps already.

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::time::now_utc;
use crate::{Error, Library, Result};

const ME: &str = "me";

/// The periods a goal can be set for.
pub const PERIODS: [&str; 4] = ["day", "week", "month", "year"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadingGoal {
    /// How many to finish.
    pub books: u32,
    /// "day", "week", "month" or "year".
    pub period: String,
}

impl Library {
    /// The goal, or None when there isn't one.
    pub fn reading_goal(&self) -> Result<Option<ReadingGoal>> {
        let row: Option<(u32, String)> = self
            .conn
            .query_row("SELECT books, period FROM reading_goal WHERE id = ?1", params![ME], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?;
        Ok(row.filter(|(books, period)| *books > 0 && PERIODS.contains(&period.as_str())).map(|(books, period)| ReadingGoal { books, period }))
    }

    /// Sets the goal; 0 books takes it away (on every device).
    pub fn set_reading_goal(&self, books: u32, period: &str) -> Result<Option<ReadingGoal>> {
        if !PERIODS.contains(&period) {
            return Err(Error::Unsuitable("Choose a day, week, month or year.".into()));
        }
        if books > 100_000 {
            return Err(Error::Unsuitable("Choose a smaller number.".into()));
        }
        self.conn.execute(
            "INSERT INTO reading_goal (id, books, period, updated_at) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(id) DO UPDATE SET books = excluded.books, period = excluded.period, updated_at = excluded.updated_at",
            params![ME, books, period, now_utc()],
        )?;
        self.reading_goal()
    }
}

#[cfg(test)]
mod tests {
    use crate::library::tests::open_temp_library;

    #[test]
    fn a_goal_is_kept_changed_and_taken_away() {
        let (_dir, library) = open_temp_library();
        assert_eq!(library.reading_goal().unwrap(), None);
        let goal = library.set_reading_goal(120, "year").unwrap().unwrap();
        assert_eq!((goal.books, goal.period.as_str()), (120, "year"));
        assert_eq!(library.set_reading_goal(3, "week").unwrap().unwrap().period, "week");
        assert_eq!(library.set_reading_goal(0, "week").unwrap(), None);
        assert!(library.set_reading_goal(3, "fortnight").is_err());
    }
}
