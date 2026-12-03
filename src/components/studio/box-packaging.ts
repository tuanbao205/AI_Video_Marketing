import type { BoxPackagingSettings } from "./types";
import { isPackagingFamilyId } from "./packaging-intelligence";

// Physical dimensions are supplied by the user, not estimated from perspective photos.
export const defaultBoxPackaging: BoxPackagingSettings = {
  enabled: false, lengthCm: 45.5, widthCm: 22, thicknessCm: 4.5,
};

export function validBoxPackaging(value: unknown): value is BoxPackagingSettings {
  if (!value || typeof value !== "object") return false;
  const box = value as Record<string, unknown>;
  return typeof box.enabled === "boolean" &&
    (box.familyId === undefined || isPackagingFamilyId(box.familyId)) &&
    [box.lengthCm, box.widthCm, box.thicknessCm]
      .every((number) => typeof number === "number" && Number.isFinite(number) && number >= 0.1 && number <= 300);
}

export function boxPackagingFor(project: { boxPackaging?: BoxPackagingSettings }): BoxPackagingSettings | null {
  return validBoxPackaging(project.boxPackaging) && project.boxPackaging.enabled ? project.boxPackaging : null;
}

const number = (value: number) => String(Number(value.toFixed(2)));

/** Ratio constraints are written into each individual Muse prompt; pixels cannot establish real-world cm. */
export function boxPackagingInstructions(box: BoxPackagingSettings, language: "en" | "vi" = "en") {
  const { lengthCm, widthCm, thicknessCm } = box;
  const l = number(lengthCm), w = number(widthCm), t = number(thicknessCm);
  const lw = number(lengthCm / widthCm), lt = number(lengthCm / thicknessCm), wt = number(widthCm / thicknessCm);
  return language === "vi" ? [
    "CHẾ ĐỘ HỘP GIẤY — QUY TẮC HÌNH HỌC ƯU TIÊN:",
    `Kích thước ĐÓNG HỘP do người dùng cung cấp: dài ${l} cm × rộng ${w} cm × dày ${t} cm.`,
    `Tỷ lệ hình học dài:rộng ${lw}:1; dài:dày ${lt}:1; rộng:dày ${wt}:1. Không nhầm chiều dày với chiều rộng.`,
    "Cùng MỘT chiếc hộp thật trong tất cả cảnh. Giữ nguyên vật liệu, đường gấp, logo, họa tiết, cấu trúc nắp; ảnh gốc là chuẩn cho các chi tiết này.",
    "Ở góc quay 3/4, phối cảnh có thể thay đổi chiều dài biểu kiến nhưng tuyệt đối không đổi hình dáng thực hoặc làm thành hộp giày sâu, hộp vuông hay vali.",
    "Đối với thao tác MC cầm/mở: bàn tay phải tương xứng với kích thước vật lý; nắp mở theo cơ cấu thật từ ảnh; chiều dày là chiều cao khi ĐÓNG, không áp lên chiều cao của nắp đã mở.",
    "Chỉ mô tả kích thước bằng lời thoại nếu brief/cảnh yêu cầu. Không thêm chữ, thước đo hoặc nhãn kích thước trên màn hình.",
  ].join("\n") : [
    "BOX-PACKAGING GEOMETRY LOCK — HIGH PRIORITY, EACH SHOT:",
    `User-measured CLOSED box dimensions: LENGTH ${l} cm × WIDTH ${w} cm × THICKNESS ${t} cm.`,
    `True physical ratios: length/width ${lw}:1, length/thickness ${lt}:1, width/thickness ${wt}:1. THICKNESS is the small closed-box height, not its width.`,
    "Depict the exact SAME physical box across shots. The uploaded original photographs are authoritative for the real lid structure, materials, folds, logo, printing and colors.",
    "Perspective and foreshortening may alter apparent pixel proportions; never change the actual 3D box proportions, deepen it into a shoebox, square it off, inflate it, or reshape its lid.",
    "For presenter holding or unboxing: realistic hand-to-box scale. Opening must follow the actual lid/fold construction in the reference photos. The specified thickness is measured when CLOSED; it is NOT the height of the raised open lid.",
    "Keep the printed branding as in the source photographs. Do not add dimensions, measurement overlays, rulers, extra text, products or props unless the scene explicitly calls for them.",
    "Use one manageable action and one camera path. When dimensions would be obscured by hands, favor a visible flat side or an unoccluded three-quarter view.",
  ].join("\n");
}
