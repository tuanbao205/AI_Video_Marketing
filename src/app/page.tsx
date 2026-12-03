/** @format */

"use client";

import { useState, type FormEvent } from "react";

const steps = [
  "Nhập yêu cầu",
  "Storyboard",
  "Chọn AI",
  "Tạo video",
  "Ghép & Xuất",
];

export default function StudioPage() {
  const [step, setStep] = useState(0);

  const [projectName, setProjectName] = useState("");
  const [product, setProduct] = useState("");
  const [request, setRequest] = useState("");

  const [ratio, setRatio] = useState("9:16");
  const [duration, setDuration] = useState("30");

  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState("");

  function nextStep(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!projectName.trim() || !product.trim() || !request.trim()) {
      setError("Vui lòng nhập đầy đủ 3 thông tin bắt buộc.");
      return;
    }

    if (!Number.isSafeInteger(Number(duration)) || Number(duration) < 1) {
      setError("Thời lượng cần là số giây nguyên dương.");
      return;
    }
    setError("");
    setStep(1);
  }

  return (
    <div className="min-h-screen bg-slate-950 text-white">
      {/* HEADER */}
      <header className="border-b border-slate-800 px-6 py-5">
        <h1 className="text-xl font-bold">AI Video Marketing Studio</h1>

        <p className="mt-1 text-sm text-slate-400">
          Từ ý tưởng đến video quảng cáo hoàn chỉnh
        </p>
      </header>

      <main className="mx-auto max-w-4xl px-4 py-8">
        {/* CÁC BƯỚC */}
        <div className="mb-8 flex flex-wrap gap-2">
          {steps.map((name, index) => (
            <div
              key={name}
              className={
                "rounded-lg border px-3 py-2 text-sm " +
                (step === index
                  ? "border-blue-500 bg-blue-600 text-white"
                  : "border-slate-700 bg-slate-900 text-slate-400")
              }>
              {index + 1}. {name}
            </div>
          ))}
        </div>

        {/* BƯỚC 1: NHẬP YÊU CẦU */}
        {step === 0 && (
          <form
            onSubmit={nextStep}
            className="space-y-6 rounded-xl border border-slate-800 bg-slate-900 p-6">
            <div>
              <h2 className="text-xl font-semibold">Tạo video mới</h2>

              <p className="mt-1 text-sm text-slate-400">
                Nhập thông tin cần thiết để xây dựng kịch bản.
              </p>
            </div>

            {/* TÊN DỰ ÁN */}
            <div>
              <label
                htmlFor="project-name"
                className="mb-2 block text-sm font-medium">
                Tên dự án *
              </label>

              <input
                id="project-name"
                type="text"
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                placeholder="Ví dụ: Quảng cáo mỹ phẩm TikTok"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 p-3 outline-none focus:border-blue-500"
              />
            </div>

            {/* SẢN PHẨM */}
            <div>
              <label
                htmlFor="product"
                className="mb-2 block text-sm font-medium">
                Sản phẩm / dịch vụ *
              </label>

              <input
                id="product"
                type="text"
                value={product}
                onChange={(e) => setProduct(e.target.value)}
                placeholder="Ví dụ: Serum dưỡng da"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 p-3 outline-none focus:border-blue-500"
              />
            </div>

            {/* YÊU CẦU VIDEO */}
            <div>
              <label
                htmlFor="video-request"
                className="mb-2 block text-sm font-medium">
                Bạn muốn tạo video như thế nào? *
              </label>

              <textarea
                id="video-request"
                value={request}
                onChange={(e) => setRequest(e.target.value)}
                rows={5}
                placeholder="Ví dụ: Tạo video quảng cáo serum phong cách sang trọng, nhấn mạnh công dụng dưỡng ẩm, có cảnh cận sản phẩm và người mẫu sử dụng..."
                className="w-full rounded-lg border border-slate-700 bg-slate-950 p-3 outline-none focus:border-blue-500"
              />
            </div>

            {/* CẤU HÌNH CƠ BẢN */}
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="ratio"
                  className="mb-2 block text-sm font-medium">
                  Tỷ lệ video
                </label>

                <select
                  id="ratio"
                  value={ratio}
                  onChange={(e) => setRatio(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 p-3">
                  <option value="9:16">9:16 — TikTok / Reels</option>
                  <option value="16:9">16:9 — YouTube</option>
                  <option value="1:1">1:1 — Vuông</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="duration"
                  className="mb-2 block text-sm font-medium">
                  Thời lượng mục tiêu
                </label>

                <input
                  id="duration"
                  type="number"
                  min="1"
                  step="1"
                  value={duration}
                  onChange={(e) => setDuration(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 p-3"
                  aria-describedby="duration-hint" />
                <p id="duration-hint" className="mt-1 text-xs text-slate-400">Đơn vị: giây. Không giới hạn tổng thời lượng trong form.</p>
              </div>
            </div>

            {/* ẢNH / VIDEO THAM CHIẾU */}
            <div>
              <label
                htmlFor="reference-files"
                className="mb-2 block text-sm font-medium">
                Ảnh / video tham chiếu
              </label>

              <input
                id="reference-files"
                type="file"
                multiple
                accept=".jpg,.jpeg,.png,.webp,.mp4,.mov"
                onChange={(e) => {
                  const selected = Array.from(e.target.files ?? []);

                  setFiles((previous) => [...previous, ...selected]);

                  e.currentTarget.value = "";
                }}
                className="block w-full rounded-lg border border-dashed border-slate-700 bg-slate-950 p-4 text-sm"
              />

              {files.length > 0 && (
                <div className="mt-3 space-y-2">
                  {files.map((file, index) => (
                    <div
                      key={`${file.name}-${index}`}
                      className="flex items-center justify-between gap-3 rounded-lg bg-slate-800 p-3">
                      <span className="min-w-0 break-all text-sm">
                        {file.name}
                      </span>

                      <button
                        type="button"
                        onClick={() =>
                          setFiles((previous) =>
                            previous.filter((_, i) => i !== index),
                          )
                        }
                        className="shrink-0 text-sm text-red-400 hover:text-red-300">
                        Xóa
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <p className="mt-2 text-xs text-slate-500">
                File hiện chỉ được chọn trên máy, chưa upload.
              </p>
            </div>

            {/* LỖI */}
            {error && (
              <p role="alert" className="text-sm text-red-400">
                {error}
              </p>
            )}

            {/* TIẾP TỤC */}
            <div className="flex justify-end border-t border-slate-800 pt-5">
              <button
                type="submit"
                className="rounded-lg bg-blue-600 px-6 py-3 font-medium hover:bg-blue-500">
                Tiếp tục → Kịch bản
              </button>
            </div>
          </form>
        )}

        {/* BƯỚC 2: STORYBOARD - SẼ XÂY TIẾP */}
        {step === 1 && (
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-6">
            <h2 className="text-xl font-semibold">Storyboard</h2>

            <p className="mt-3 text-sm text-slate-400">Dữ liệu bạn vừa nhập:</p>

            <div className="mt-4 space-y-2 rounded-lg bg-slate-950 p-4 text-sm">
              <p>
                <strong>Dự án:</strong> {projectName}
              </p>
              <p>
                <strong>Sản phẩm:</strong> {product}
              </p>
              <p className="whitespace-pre-wrap">
                <strong>Yêu cầu:</strong> {request}
              </p>
              <p>
                <strong>Tỷ lệ:</strong> {ratio}
              </p>
              <p>
                <strong>Thời lượng:</strong> {duration} giây
              </p>
              <p>
                <strong>Media:</strong> {files.length} tệp đã chọn
              </p>
            </div>

            <p className="mt-5 text-sm text-amber-400">
              Giao diện xây dựng kịch bản sẽ được bổ sung ở bước tiếp theo.
            </p>

            <button
              type="button"
              onClick={() => setStep(0)}
              className="mt-6 rounded-lg border border-slate-700 px-5 py-2 text-sm hover:bg-slate-800">
              ← Quay lại chỉnh sửa
            </button>
          </div>
        )}
      </main>
    </div>
  );
}
