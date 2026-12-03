import type { KeyboardEvent } from "react";
import s from "./studio.module.css";

export interface Suggestion {
  key: string;
  label: string;
  description?: string;
}

export const skills = [
  { key: "/kịch_bản", label: "/kịch_bản", description: "Tạo storyboard từ ý tưởng" },
  { key: "/chia_cảnh", label: "/chia_cảnh", description: "Mở storyboard để chia cảnh" },
  { key: "/tạo_video", label: "/tạo_video", description: "Mở phần tạo video DEMO" },
  { key: "/sửa_cảnh", label: "/sửa_cảnh", description: "Mở storyboard để chỉnh cảnh" },
] as const satisfies readonly Suggestion[];

export function tokenAt(text: string, caret: number) {
  const match = text.slice(0, caret).match(/(?:^|\s)([@/][\p{L}\p{M}\p{N}_-]*)$/u);
  if (!match) return null;
  const following = text.slice(caret).match(/^[\p{L}\p{M}\p{N}_-]*/u)?.[0] ?? "";
  return { start: caret - match[1].length, end: caret + following.length, value: match[1] };
}

export function filterSuggestions(options: readonly Suggestion[], query: string) {
  const normalized = query.toLocaleLowerCase("vi").normalize("NFC");
  return options.filter((option) => option.key.toLocaleLowerCase("vi").includes(normalized)
    || (normalized.length > 1 && option.description?.toLocaleLowerCase("vi").includes(normalized.slice(1))));
}

export function handleSuggestionKey(
  event: KeyboardEvent, options: readonly Suggestion[], index: number,
  select: (option: Suggestion) => void, setIndex: (index: number) => void, close: () => void,
) {
  if (event.nativeEvent.isComposing || event.keyCode === 229) return false;
  if (event.key === "Escape") {
    event.preventDefault();
    close();
    return true;
  }
  if (!options.length) return false;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    const increment = event.key === "ArrowDown" ? 1 : -1;
    setIndex((index + options.length + increment) % options.length);
    return true;
  }
  if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
    event.preventDefault();
    select(options[index] ?? options[0]);
    return true;
  }
  return false;
}

export function Suggestions({ id, label, options, index, choose, empty }:
  { id: string; label: string; options: readonly Suggestion[]; index: number; choose: (option: Suggestion) => void; empty: string }) {
  return (
    <div id={id} role="listbox" aria-label={label} className={s.suggestions}>
      {options.length === 0 && <div className={s.suggestionEmpty}>{empty}</div>}
      {options.map((option, itemIndex) => (
        <button type="button" tabIndex={-1} role="option" aria-selected={index === itemIndex}
          id={`${id}-${itemIndex}`} key={option.key} onMouseDown={(event) => event.preventDefault()} onClick={() => choose(option)}>
          <strong>{option.label}</strong>
          {option.description && <span>{option.description}</span>}
        </button>
      ))}
    </div>
  );
}
