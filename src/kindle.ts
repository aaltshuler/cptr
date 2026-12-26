import { LaunchProps, showHUD, showToast, Toast } from "@raycast/api";
import { importKindle } from "./lib/kindle";
import { store } from "./lib/support";

export default async function Command(
  props: LaunchProps<{ arguments: { query: string } }>,
) {
  const toast = await showToast({
    style: Toast.Style.Animated,
    title: "Checking Kindle highlights…",
  });
  try {
    const result = await importKindle(
      props.arguments.query,
      store().root,
      (progress) => {
        toast.message = progress;
      },
    );
    await toast.hide();
    await showHUD(result);
  } catch (err) {
    toast.style = Toast.Style.Failure;
    toast.title = "Kindle import failed";
    toast.message = err instanceof Error ? err.message : String(err);
  }
}
