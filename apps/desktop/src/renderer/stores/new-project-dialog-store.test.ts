import { beforeEach, describe, expect, it } from "vitest";
import { useNewProjectDialogStore } from "./new-project-dialog-store";

describe("useNewProjectDialogStore", () => {
  beforeEach(() => {
    useNewProjectDialogStore.setState({
      open: false,
      request: 0,
      mode: "folder",
      folder: null,
      busy: false,
    });
  });

  it("opens on Open Folder by default and carries a dropped folder", () => {
    const { show } = useNewProjectDialogStore.getState();
    show();
    expect(useNewProjectDialogStore.getState()).toMatchObject({
      open: true,
      request: 1,
      mode: "folder",
      folder: null,
    });
    show("folder", "/papers/thesis");
    expect(useNewProjectDialogStore.getState()).toMatchObject({
      request: 2,
      folder: "/papers/thesis",
    });
    show("blank");
    expect(useNewProjectDialogStore.getState()).toMatchObject({
      request: 3,
      mode: "blank",
      folder: null,
    });
  });

  it("keeps the form while a project is being created", () => {
    const { show } = useNewProjectDialogStore.getState();
    show("overleaf");
    useNewProjectDialogStore.setState({ busy: true });
    show("folder", "/papers/thesis");
    expect(useNewProjectDialogStore.getState()).toMatchObject({
      open: true,
      request: 1,
      mode: "overleaf",
      folder: null,
    });
  });
});
