import { useDownloadsChanging } from "../library/cloudDownloads";
import { Marquee } from "../components/Marquee";
import type { BookPreview } from "../api/types";
import { BookCover } from "../components/BookCover";
import { ProgressBar } from "../components/ProgressBar";
import { authorLine, percent } from "../lib/format";
import { bookContextMenu, clickBook, type BookActions } from "./bookActions";
import { EmptyNote, Section } from "./Section";
import { BookMore } from "./BookMore";

/** Books under way, with their title, author and how far along: covers on a
 * phone, and on a computer a list with a ••• menu for each. */
export function InProgress({ books, actions, onViewAll, list = false }: { books: BookPreview[]; actions: BookActions; onViewAll: () => void; list?: boolean }) {
  useDownloadsChanging();
  return (
    <Section title="In progress" onViewAll={books.length ? onViewAll : undefined} className="in-progress">
      {books.length === 0 ? (
        <EmptyNote>Books you're reading will be listed here with how far along you are.</EmptyNote>
      ) : list ? (
        <ul className="progress-list">
          {books.map((book) => (
            <li key={book.id} className="progress-row" {...bookContextMenu(book, actions, books)}>
              <button type="button" className="progress-open" onClick={() => clickBook(book, actions)} title={`${book.title}, ${authorLine(book.authors)}`}>
                <BookCover book={book} size="s" />
                <span className="progress-text">
                  <span className="book-title">{book.title}</span>
                  <span className="book-author">{authorLine(book.authors)}</span>
                  <span className="progress-line">
                    <ProgressBar value={book.totalProgression} />
                    <span className="num">{percent(book.totalProgression)}</span>
                  </span>
                </span>
              </button>
              <BookMore book={book} actions={actions} around={books} className="icon-btn icon-btn-round book-more" size={16} />
            </li>
          ))}
        </ul>
      ) : (
        <ul className="shelf">
          {books.map((book) => (
            <li key={book.id} {...bookContextMenu(book, actions, books)}>
              <button type="button" className="shelf-book" onClick={() => clickBook(book, actions)} title={`${book.title}, ${authorLine(book.authors)}`}>
                <BookCover book={book} />
                <Marquee className="book-title">{book.title}</Marquee>
                <span className="book-author">{authorLine(book.authors)}</span>
                <span className="progress-line">
                  <ProgressBar value={book.totalProgression} />
                  <span className="num">{percent(book.totalProgression)}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
