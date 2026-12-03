import type { Project } from "./types";
import { Button, IconButton, Mark } from "./ui";
import s from "./studio.module.css";

export default function ProjectSidebar({ projects, selectedId, onChoose, onCreate, onRename, onDelete, onSettings }:
  { projects: Project[]; selectedId: string | null; onChoose: (id: string) => void; onCreate: () => void;
    onRename: (project: Project) => void; onDelete: (project: Project) => void; onSettings: () => void }) {
  return (
    <aside className={s.sidebar} aria-label="Quản lý dự án">
      <div className={s.brand}>
        <span className={s.brandIcon}><span /></span>
        <div><strong>AI Video</strong><span>Marketing Studio</span></div>
      </div>
      <div className={s.projectArea}>
        <div className={s.projectTitle}><h2>Dự án</h2><span>{projects.length}</span></div>
        <Button className={s.createProject} onClick={onCreate}><Mark name="plus" /> Dự án mới</Button>
        <ul className={s.projectList} aria-label="Danh sách dự án">
          {projects.map((project) => (
            <li key={project.id} className={selectedId === project.id ? s.projectActive : ""}>
              <button className={s.projectSelect} type="button" aria-current={selectedId === project.id ? "true" : undefined}
                title={project.name} onClick={() => onChoose(project.id)}>
                <Mark name="project" /><span>{project.name}</span>
              </button>
              {selectedId === project.id && (
                <div className={s.projectActions}>
                  <IconButton icon="edit" label={`Đổi tên ${project.name}`} onClick={() => onRename(project)} />
                  <IconButton icon="close" label={`Xóa dự án ${project.name}`} onClick={() => onDelete(project)} />
                </div>
              )}
            </li>
          ))}
        </ul>
      </div>
      <div className={s.sidebarBottom}>
        <Button variant="ghost" disabled={!selectedId} onClick={onSettings}><Mark name="settings" /> Cài đặt AI</Button>
        <p><span aria-hidden="true" /> Lưu trên trình duyệt</p>
      </div>
    </aside>
  );
}
