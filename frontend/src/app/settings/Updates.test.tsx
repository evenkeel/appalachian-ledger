import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Updates, desktopBridge, explain } from "./Updates";

afterEach(() => {
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

describe("Settings → Updates", () => {
  it("is not shown outside the desktop app, and goes online only when asked", () => {
    expect(desktopBridge()).toBeNull();
    const { container } = render(<Updates bridge={null} />);
    expect(container).toBeEmptyDOMElement();

    const bridge = vi.fn();
    render(<Updates bridge={bridge} />);
    expect(screen.getByRole("button", { name: "Check for updates" })).toBeEnabled();
    expect(bridge).not.toHaveBeenCalled();
  });

  it("finds the desktop app's bridge", () => {
    const invoke = vi.fn();
    (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = { invoke };
    expect(desktopBridge()).toBe(invoke);
  });

  it("says when this is the newest version", async () => {
    const bridge = vi.fn().mockResolvedValue({ current: "0.1.0-beta.4", available: null, notes: null });
    render(<Updates bridge={bridge} />);
    press("Check for updates");
    expect(await screen.findByText("You have the newest version (0.1.0-beta.4).")).toBeInTheDocument();
    expect(bridge).toHaveBeenCalledWith("check_update");
  });

  it("offers a newer version and installs exactly the one it offered", async () => {
    const bridge = vi.fn(async (command: string) =>
      command === "check_update" ? { current: "0.1.0-beta.4", available: "0.1.0-beta.5", notes: "Fixes the card reminder." } : new Promise(() => {}),
    );
    render(<Updates bridge={bridge} />);
    press("Check for updates");
    expect(await screen.findByText("0.1.0-beta.5")).toBeInTheDocument();
    expect(screen.getByText("Fixes the card reminder.")).toBeInTheDocument();
    press("Update now");
    expect(bridge).toHaveBeenLastCalledWith("install_update", { version: "0.1.0-beta.5" });
    expect(await screen.findByText(/The app will close and open again by itself/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Check for updates" })).toBeDisabled();
  });

  it("explains a failed install in plain words and lets you try again", async () => {
    const bridge = vi.fn(async (command: string) => {
      if (command === "check_update") return { current: "0.1.0-beta.4", available: "0.1.0-beta.5", notes: null };
      throw "The signature verification failed";
    });
    render(<Updates bridge={bridge} />);
    press("Check for updates");
    await screen.findByRole("button", { name: "Update now" });
    press("Update now");
    expect(await screen.findByRole("alert")).toHaveTextContent("did not pass its safety check, so nothing was installed");
    expect(screen.getByRole("button", { name: "Update now" })).toBeEnabled();
  });

  it("explains an unreachable update server", async () => {
    const bridge = vi.fn().mockRejectedValue("Could not fetch a valid release JSON from the remote");
    render(<Updates bridge={bridge} />);
    press("Check for updates");
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not reach the update server");
    expect(screen.getByRole("button", { name: "Check for updates" })).toBeEnabled();
  });

  it("never shows a raw error without saying nothing changed", () => {
    expect(explain(new Error("disk on fire"))).toBe("Something went wrong, and nothing was changed. (disk on fire)");
    expect(explain("The newest version is now 0.1.0-beta.6. Check again.")).toMatch(/newer version came out/);
  });
});
