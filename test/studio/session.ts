import { expect } from "vitest";

export type StudioFetch = (pathname: string, init?: RequestInit) => Promise<Response>;

export async function openStudioSession(launchUrl: string): Promise<StudioFetch> {
  const launch = await fetch(launchUrl, { redirect: "manual" });
  expect(launch.status).toBe(303);
  expect(launch.headers.get("location")).toBe("/");
  const setCookie = launch.headers.get("set-cookie") ?? "";
  expect(setCookie).toMatch(/; HttpOnly; SameSite=Strict; Path=\/$/);
  const cookie = setCookie.split(";")[0]!;
  const { origin } = new URL(launchUrl);
  return (pathname, init) =>
    fetch(`${origin}${pathname}`, { ...init, headers: { ...init?.headers, Cookie: cookie } });
}
