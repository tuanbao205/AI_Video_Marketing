import { useState } from "react";
import type { FormEvent } from "react";
import { getPromptProvider, isPromptProvider, promptProviderIds, promptProviders } from "../../lib/ai/catalog";
import type { PromptProviderStatuses } from "../../lib/ai/catalog";
import {
  AI_STAGES, defaultSettingsForStage, demoSettings, describeSettings, isMuseVideoSettings, museVideoSettings, resolveSettings,
} from "./model";
import { writeProject, writeStudio } from "./store";
import type { AiStage, CostUnit, GenerationSettings, Project, StoryboardScene, StudioData } from "./types";
import { Button, DemoBadge, Dialog, Field } from "./ui";
import s from "./studio.module.css";

type SettingsFormProps = {
  initial: GenerationSettings;
  stage: AiStage;
  optional?: boolean;
  canReset: boolean;
  onSave: (settings: GenerationSettings | null) => void;
  onClose: () => void;
  resetLabel: string;
};

function SettingsForm({ initial, stage, optional, canReset, onSave, onClose, resetLabel }: SettingsFormProps) {
  const [settings, setSettings] = useState(initial);
  const [durations, setDurations] = useState(initial.supportedDurations.join(", "));
  const [amount, setAmount] = useState(initial.estimatedCost?.amount.toString() ?? "");
  const [unit, setUnit] = useState<CostUnit>(initial.estimatedCost?.unit ?? "credit");
  const [error, setError] = useState("");
  const isVideo = stage === "video";
  const usesMuse = isVideo && isMuseVideoSettings(settings);
  const active = !optional || settings.enabled;

  function selectMuse() {
    setSettings(museVideoSettings);
    setDurations("");
    setAmount("");
    setUnit("credit");
    setError("");
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = durations.trim() && isVideo ? durations.split(/[,;\s]+/u).filter(Boolean).map(Number) : [];
    if (values.some((duration) => !Number.isInteger(duration) || duration < 1 || duration > 60)) {
      setError("Nhập các thời lượng nguyên từ 1 đến 60 giây, cách nhau bằng dấu phẩy.");
      return;
    }
    if (active && (!settings.website.trim() || !settings.model.trim())) {
      setError("Nhập cả website và model, hoặc dùng cấu hình DEMO.");
      return;
    }
    onSave({
      ...settings,
      website: settings.website.trim(),
      model: settings.model.trim(),
      supportedDurations: [...new Set(values)].sort((a, b) => a - b),
      estimatedCost: isVideo && amount !== "" ? { amount: Number(amount), unit } : null,
    });
  }

  return (
    <form className={s.stack} onSubmit={submit}>
      {optional && (
        <label className={s.checkLabel}>
          <input type="checkbox" checked={settings.enabled} onChange={(event) => setSettings({ ...settings, enabled: event.target.checked })} />
          Bật cấu hình công đoạn tùy chọn
        </label>
      )}
      <div className={s.formGrid}>
        <Field label="Website AI">
          <input required={active} maxLength={120} value={settings.website} placeholder="Tên website hoặc tên miền"
            onChange={(event) => setSettings({ ...settings, website: event.target.value, kind: "unverified" })} />
        </Field>
        <Field label="Model">
          <input required={active} maxLength={120} value={settings.model} placeholder="Tên model theo website"
            onChange={(event) => setSettings({ ...settings, model: event.target.value, kind: "unverified" })} />
        </Field>
      </div>
      <div className={s.inlineMeta}>
        <span className={s.pill}>{settings.kind === "demo" ? "Mô phỏng nội bộ" : "Chưa xác minh"}</span>
        {isVideo && <Button variant="ghost" onClick={selectMuse}>Dùng cấu hình Muse.ai</Button>}
        <Button variant="ghost" onClick={() => setSettings((current) => ({
          ...current, kind: "demo", enabled: true, website: demoSettings.website, model: demoSettings.model,
        }))}>Dùng cấu hình DEMO</Button>
      </div>
      {isVideo && (
        <>
          <div className={s.formGrid}>
            <Field label="Tỷ lệ khung hình">
              <select value={settings.aspectRatio} onChange={(event) => setSettings({
                ...settings, aspectRatio: event.target.value as GenerationSettings["aspectRatio"],
              })}>
                <option value="9:16">9:16 · Dọc</option>
                <option value="16:9">16:9 · Ngang</option>
                <option value="1:1">1:1 · Vuông</option>
              </select>
            </Field>
            <Field label="Thời lượng hỗ trợ (giây)">
              <input value={durations} maxLength={100} placeholder="Ví dụ 5, 8, 10" onChange={(event) => setDurations(event.target.value)} />
            </Field>
          </div>
          <div className={s.formGrid}>
            <Field label="Chi phí dự kiến mỗi cảnh">
              <input type="number" min="0" max="1000000000000" step="any" value={amount} placeholder="Chưa xác định"
                onChange={(event) => setAmount(event.target.value)} />
            </Field>
            <Field label="Đơn vị">
              <select value={unit} onChange={(event) => setUnit(event.target.value as CostUnit)}>
                <option value="credit">Credit</option><option value="USD">USD</option><option value="VND">VND</option>
              </select>
            </Field>
          </div>
          <p className={s.muted}>Để trống thời lượng hoặc chi phí khi website chưa cung cấp thông tin.</p>
        </>
      )}
      {usesMuse ? (
        <p className={s.muted}>Studio tự mở cửa sổ Muse.ai, gửi prompt, tải clip và ghép MP4. Studio tự tải Chromium trong lần mở đầu tiên nếu máy chưa có.</p>
      ) : <p className={s.muted}>Cấu hình lưu trong trình duyệt. Kết nối website và kiểm tra phiên đăng nhập sẽ có khi nối Backend.</p>}
      {error && <p role="alert" className={s.error}>{error}</p>}
      <div className={s.dialogActions}>
        {canReset && <Button className={s.dialogLeading} variant="ghost" onClick={() => onSave(null)}>{resetLabel}</Button>}
        <Button onClick={onClose}>Hủy</Button>
        <Button type="submit" variant="primary">Lưu cấu hình</Button>
      </div>
    </form>
  );
}

export default function AISettings({ data, project, scene, promptStatuses, initialStage = scene ? "video" : "prompt", onClose }:
  { data: StudioData; project: Project; scene?: StoryboardScene; promptStatuses: PromptProviderStatuses; initialStage?: AiStage; onClose: () => void }) {
  const [stage, setStage] = useState<AiStage>(initialStage);
  const [scope, setScope] = useState<"project" | "default">("project");
  const usesPromptProvider = stage === "script" || stage === "prompt" || stage === "vision";
  const provider = getPromptProvider(data.promptProvider);
  const { keyEnv, modelEnv, keyPage, keyUrl } = promptProviders[provider];
  const status = promptStatuses[provider];
  const optional = AI_STAGES.find((item) => item.id === stage)?.optional;
  const saved = scene ? scene.settingsOverride : scope === "project" ? project.ai[stage] : data.defaults[stage];
  const inherited = scope === "project" ? resolveSettings(data, project, stage) : defaultSettingsForStage(stage);
  const initial = saved ?? inherited;

  function save(settings: GenerationSettings | null) {
    if (scene) {
      writeProject(project.id, (current) => ({
        ...current, scenes: current.scenes.map((item) => item.id === scene.id ? { ...item, settingsOverride: settings } : item),
      }));
    } else if (scope === "project") {
      writeProject(project.id, (current) => {
        const ai = { ...current.ai };
        if (settings) ai[stage] = settings;
        else delete ai[stage];
        return { ...current, ai };
      });
    } else {
      writeStudio((current) => {
        const defaults = { ...current.defaults };
        if (settings) defaults[stage] = settings;
        else delete defaults[stage];
        return { ...current, defaults };
      });
    }
    onClose();
  }

  return (
    <Dialog title={scene ? `Cài đặt AI · ${scene.name || "Cảnh"}` : "Cài đặt AI"} onClose={onClose}>
      <div className={s.stack}>
        {scene ? <p className={s.muted}>Cấu hình dự án · {describeSettings(inherited)}</p> : (
          <div className={s.formGrid}>
            <Field label="Công đoạn">
              <select value={stage} onChange={(event) => setStage(event.target.value as AiStage)}>
                {AI_STAGES.map((item) => <option value={item.id} key={item.id}>{item.label}</option>)}
              </select>
            </Field>
            {!usesPromptProvider && <Field label="Áp dụng cho">
              <select value={scope} onChange={(event) => setScope(event.target.value as typeof scope)}>
                <option value="project">Dự án này</option><option value="default">Mặc định chung</option>
              </select>
            </Field>}
          </div>
        )}
        {usesPromptProvider ? (
          <>
            <Field label="AI tạo prompt">
              <select value={provider} onChange={(event) => {
                const value = event.target.value;
                if (isPromptProvider(value)) writeStudio((state) => ({ ...state, promptProvider: value }));
              }}>
                {promptProviderIds.map((id) => <option value={id} key={id}>{promptProviders[id].label}</option>)}
              </select>
            </Field>
            <div className={s.inlineMeta} role="status"><span className={s.pill}>
              {!status.configured ? "Chưa thêm API key" : status.model || `${modelEnv} không hợp lệ`}
            </span></div>
            <p className={s.muted}>{stage === "vision"
              ? "Vision dùng cùng API key và model tạo kịch bản, tự phân tích ảnh trước khi chia cảnh. Ảnh không được lưu trên server Studio."
              : "Áp dụng cho kịch bản mới và khi viết lại prompt tiếng Anh trong mọi dự án."}</p>
            {!status.configured ? (
              <p className={s.muted}>Tạo API key tại <a href={keyUrl} target="_blank" rel="noreferrer">{keyPage}</a>,
                thêm <code>{keyEnv}</code> vào <code>frontend/.env.local</code>, rồi khởi động lại Studio.</p>
            ) : !status.model && <p className={s.muted}>Kiểm tra <code>{modelEnv}</code> trong <code>frontend/.env.local</code>.</p>}
            <div className={s.dialogActions}><Button onClick={onClose}>Đóng</Button></div>
          </>
        ) : (
          <>
            <div className={s.inlineMeta}><DemoBadge /><span>Nút tạo DEMO mô phỏng lượt tạo trong Studio.</span></div>
            <SettingsForm key={`${scope}:${stage}:${scene?.id ?? ""}`} initial={initial} stage={stage} optional={optional}
              canReset={Boolean(saved)} resetLabel={scope === "default" ? "Xóa mặc định" : scene ? "Dùng cấu hình dự án" : "Dùng mặc định chung"}
              onSave={save} onClose={onClose} />
          </>
        )}
      </div>
    </Dialog>
  );
}
