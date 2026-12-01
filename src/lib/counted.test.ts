import { describe, expect, it } from "vitest";
import { counted, failedNote, itemWord } from "./counted";

const book = { format: "epub", audioType: null };
const song = { format: "mp3", audioType: "music" as const };
const episode = { format: "mp3", audioType: "podcast" as const };
const audiobook = { format: "m4b", audioType: "audiobook" as const };

describe("counted words", () => {
  it("names each kind of item", () => {
    expect(itemWord(book)).toBe("book");
    expect(itemWord({ format: "pdf", audioType: null })).toBe("document");
    expect(itemWord(song)).toBe("song");
    expect(itemWord(episode)).toBe("episode");
    expect(itemWord(audiobook)).toBe("audiobook");
  });
  it("counts with the right word", () => {
    expect(counted([book])).toBe("1 book");
    expect(counted([song, song], 10)).toBe("10 songs");
    expect(counted([song, episode])).toBe("2 items");
  });
  it("adds failures only when there are some", () => {
    expect(failedNote(0)).toBe("");
    expect(failedNote(2)).toBe(" 2 failed.");
  });
});
