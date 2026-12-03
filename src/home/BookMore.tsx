// A book's ••• button: the same menu as right-click or a long press, in every
// place a book is shown (consistency audit, 3 December).

import type { BookPreview } from "../api/types";
import { Icon } from "../components/Icon";
import { Menu } from "../components/Menu";
import { useDownloadsChanging } from "../library/cloudDownloads";
import { bookMenu, type BookActions } from "./bookActions";

export function BookMore({ book, actions, around, className, size, align }: {
  book: BookPreview;
  actions: BookActions;
  /** The books it's shown among, for Previous and Next in Edit info. */
  around?: BookPreview[];
  className?: string;
  size?: number;
  align?: "start" | "end";
}) {
  // Its Download / Stop item follows a download as it goes.
  useDownloadsChanging();
  return <Menu label={`More for ${book.title}`} className={className} trigger={<Icon name="more" size={size} />} items={() => bookMenu(book, actions, around)} align={align} />;
}
