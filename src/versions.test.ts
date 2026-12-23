// Every place that names TBV's version must agree: the Windows installer and
// its updater take theirs from src-tauri/tauri.conf.json, so one left behind
// ships an update under the old number, and publishing skips it (0.251.40).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (path: string) => readFileSync(resolve(__dirname, "..", path), "utf8");

test("the version is the same in every file that names it", () => {
  const version = JSON.parse(read("package.json")).version as string;
  expect(JSON.parse(read("src-tauri/tauri.conf.json")).version).toBe(version);
  for (const toml of ["src-tauri/Cargo.toml", "crates/tbv-core/Cargo.toml", "crates/tbv-speech/Cargo.toml", "crates/tauri-plugin-tbv-ios/Cargo.toml"]) {
    expect(read(toml).match(/^version = "([^"]+)"/m)?.[1], toml).toBe(version);
  }
  for (const page of ["src/settings/DeskAbout.tsx", "src/settings/OtherTabs.tsx"]) {
    expect(read(page), page).toContain(`useState("${version}")`);
  }
});
