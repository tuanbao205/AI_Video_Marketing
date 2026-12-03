import { useId, useState } from "react";
import type { MediaAsset, SceneReference } from "./types";
import { filterSuggestions, handleSuggestionKey, Suggestions } from "./suggestions";
import type { Suggestion } from "./suggestions";
import { IconButton } from "./ui";
import s from "./studio.module.css";

export default function References({ media, references, onChange, disabled }:
  { media: MediaAsset[]; references: SceneReference[]; onChange: (refs: SceneReference[]) => void; disabled: boolean }) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const current = new Set(references.map(({ mediaId }) => mediaId));
  const selected = media.filter(({ id }) => current.has(id));
  const options = filterSuggestions(media.filter(({ id }) => !current.has(id)).map((asset) => ({
    key: `@${asset.alias}`, label: `@${asset.alias}`, description: asset.name,
  })), query.trim());
  const active = Math.min(index, options.length - 1);

  function choose(option: Suggestion) {
    const asset = media.find(({ alias }) => `@${alias}` === option.key);
    if (!asset) return;
    onChange([...references, { mediaId: asset.id }]);
    setQuery("");
    setIndex(0);
    setOpen(false);
  }

  return (
    <div className={s.referenceField}>
      <span className={s.fieldLabel}>Media tham chiếu</span>
      {selected.length > 0 && (
        <ul className={s.chips}>
          {selected.map((asset) => (
            <li key={asset.id} title={asset.name}>
              <span>@{asset.alias}</span>
              <IconButton disabled={disabled} icon="close" label={`Bỏ tham chiếu ${asset.name}`}
                onClick={() => onChange(references.filter(({ mediaId }) => mediaId !== asset.id))} />
            </li>
          ))}
        </ul>
      )}
      {media.length ? (
        <div className={s.referenceSearch}>
          <input value={query} placeholder="Gõ @ để chọn media" aria-label="Tìm media cho cảnh"
            aria-autocomplete="list" aria-controls={open && !disabled ? listId : undefined}
            aria-activedescendant={open && active >= 0 && !disabled ? `${listId}-${active}` : undefined}
            disabled={disabled}
            onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}
            onChange={(event) => { setQuery(event.target.value); setIndex(0); setOpen(true); }}
            onKeyDown={(event) => {
              if (open) handleSuggestionKey(event, options, active, choose, setIndex, () => setOpen(false));
              else if (event.key === "ArrowDown") { event.preventDefault(); setOpen(true); }
            }} />
          {open && !disabled && <Suggestions id={listId} label="Media cho cảnh" options={options} index={active}
            choose={choose} empty="Không còn media phù hợp để gắn." />}
        </div>
      ) : <p className={s.muted}>Tải ảnh hoặc video lên thư viện media trong tab này để gắn vào cảnh.</p>}
    </div>
  );
}
