import type { ReactNode } from "react";
import "./globals.css";

export const metadata = {
  title: "AI Video Marketing Studio",
  description: "Không gian dựng video marketing ở chế độ DEMO.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="vi">
      <body>{children}</body>
    </html>
  );
}
