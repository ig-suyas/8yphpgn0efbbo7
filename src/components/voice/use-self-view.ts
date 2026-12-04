"use client";
// The self-view camera as a hook: off by default, turned on only by the candidate, local only.
// Handles: permission denied, no camera, camera busy in another app, a camera unplugged mid-interview
// (the track ends -> back to the person icon, no error screen), the permission revoked in the browser,
// and stopping every track on turn off, unmount (Leave / end screen) and page hide.
// See browser/camera.ts for the privacy rules.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { CAMERA_CONSTRAINTS, cameraErrorStatus, cameraSupported, stopStream, type CameraStatus } from "./browser/camera";

export interface SelfView {
  status: CameraStatus;
  /** The live stream while the camera is on (for the self-view <video> only). */
  stream: MediaStream | null;
  /** This browser can ask for a camera at all. */
  supported: boolean;
  start: () => Promise<void>;
  /** Turn the camera off and stop every track. */
  stop: () => void;
  toggle: () => void;
}

const noopSubscribe = () => () => {};

export function useSelfView(): SelfView {
  const [status, setStatus] = useState<CameraStatus>("off");
  const [stream, setStream] = useState<MediaStream | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  /** Bumped by every start/stop, so a late getUserMedia answer after "off" or unmount is thrown away. */
  const gen = useRef(0);
  const supported = useSyncExternalStore(noopSubscribe, () => cameraSupported(), () => false);

  const release = useCallback(() => {
    stopStream(streamRef.current);
    streamRef.current = null;
    setStream(null);
  }, []);

  const end = useCallback(
    (next: CameraStatus) => {
      gen.current += 1;
      release();
      setStatus(next);
    },
    [release],
  );

  const stop = useCallback(() => end("off"), [end]);

  const start = useCallback(async () => {
    const md = globalThis.navigator?.mediaDevices;
    if (!cameraSupported(md)) {
      setStatus("unavailable");
      return;
    }
    const mine = ++gen.current;
    release();
    setStatus("starting");
    let s: MediaStream;
    try {
      s = await md!.getUserMedia(CAMERA_CONSTRAINTS);
    } catch (e) {
      if (mine === gen.current) setStatus(cameraErrorStatus(e));
      return;
    }
    if (mine !== gen.current) {
      stopStream(s);
      return;
    }
    const track = s.getVideoTracks()[0];
    if (!track || track.readyState === "ended") {
      stopStream(s);
      setStatus("unavailable");
      return;
    }
    // Unplugged, or access revoked in the browser: the track ends. Back to the icon; the call goes on.
    track.addEventListener("ended", () => {
      if (streamRef.current === s) end("lost");
    });
    streamRef.current = s;
    setStream(s);
    setStatus("on");
  }, [end, release]);

  const toggle = useCallback(() => {
    if (streamRef.current || status === "starting") stop();
    else void start();
  }, [start, stop, status]);

  // Leave, the end screen and any other unmount: every track stops, and a pending start is dropped.
  useEffect(
    () => () => {
      gen.current += 1;
      stopStream(streamRef.current);
      streamRef.current = null;
    },
    [],
  );

  // Page hide (tab closed, navigation, bfcache): stop the camera rather than leave it running.
  useEffect(() => {
    const off = () => {
      if (streamRef.current) end("off");
    };
    window.addEventListener("pagehide", off);
    window.addEventListener("beforeunload", off);
    return () => {
      window.removeEventListener("pagehide", off);
      window.removeEventListener("beforeunload", off);
    };
  }, [end]);

  // A device was removed: some browsers end the track late or not at all, so check it here too.
  useEffect(() => {
    const md = globalThis.navigator?.mediaDevices;
    if (!md?.addEventListener) return;
    const check = () => {
      const track = streamRef.current?.getVideoTracks()[0];
      if (track && track.readyState === "ended") end("lost");
    };
    md.addEventListener("devicechange", check);
    return () => md.removeEventListener("devicechange", check);
  }, [end]);

  // The permission changed in the browser's site settings while the call is on.
  useEffect(() => {
    let status: PermissionStatus | null = null;
    let cancelled = false;
    const onChange = () => {
      if (status?.state === "denied" && streamRef.current) end("denied");
    };
    globalThis.navigator?.permissions
      ?.query({ name: "camera" as PermissionName })
      .then((p) => {
        if (cancelled) return;
        status = p;
        p.addEventListener("change", onChange);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      status?.removeEventListener("change", onChange);
    };
  }, [end]);

  return { status, stream, supported, start, stop, toggle };
}
