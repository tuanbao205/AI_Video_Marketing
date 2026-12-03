import Studio from "../../components/studio/Studio";
import { getPromptProviderStatuses } from "../../lib/ai/storyboard";

export const dynamic = "force-dynamic";

export default function StudioPage() {
  return <Studio promptStatuses={getPromptProviderStatuses()} />;
}
