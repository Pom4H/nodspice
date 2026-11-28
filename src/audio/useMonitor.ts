import { useCallback, useEffect, useRef, useState } from 'react';
import { RATE } from './source';

// Every bus shares one clock. Switching the monitor crossfades the two gains
// so an A/B comparison never restarts the transport.
export function useMonitor(tracks: Float32Array[], selected: number) {
  const ctx = useRef<AudioContext | null>(null);
  const live = useRef<{
    nodes: AudioBufferSourceNode[];
    gains: GainNode[];
    master: GainNode;
    origin: number;
  } | null>(null);
  const offset = useRef(0),
    busy = useRef(0);
  const [position, setPosition] = useState(0),
    [playing, setPlaying] = useState(false);
  const [volume, setVolume] = useState(0.7),
    [loop, setLoop] = useState(true);
  const choice = useRef(selected);
  choice.current = selected;
  const settings = useRef({ volume, loop });
  settings.current = { volume, loop };
  const duration = (tracks[0]?.length ?? 0) / RATE;
  const stop = useCallback(() => {
    busy.current++;
    const run = live.current;
    if (run) {
      const elapsed = (ctx.current?.currentTime ?? 0) - run.origin;
      offset.current =
        settings.current.loop && duration
          ? Math.max(0, elapsed) % duration
          : Math.max(0, Math.min(duration, elapsed));
      live.current = null;
      for (const n of run.nodes) {
        n.onended = null;
        n.stop();
        n.disconnect();
      }
      for (const g of run.gains) g.disconnect();
      run.master.disconnect();
    }
    setPosition(offset.current);
    setPlaying(false);
  }, [duration]);
  const start = async (at = offset.current) => {
    stop();
    if (!tracks.length) return;
    const id = busy.current;
    const ac = (ctx.current ??= new AudioContext());
    await ac.resume();
    if (id !== busy.current) return;
    const when = ac.currentTime + 0.015,
      pos = at >= duration ? 0 : Math.max(0, at);
    const master = ac.createGain();
    master.gain.value = settings.current.volume;
    master.connect(ac.destination);
    const gains: GainNode[] = [];
    const nodes = tracks.map((track, i) => {
      const buffer = ac.createBuffer(1, track.length, RATE);
      buffer.getChannelData(0).set(track);
      const n = ac.createBufferSource(),
        g = ac.createGain();
      n.buffer = buffer;
      n.loop = settings.current.loop;
      g.gain.value = i === choice.current ? 1 : 0;
      n.connect(g).connect(master);
      gains.push(g);
      return n;
    });
    live.current = { nodes, gains, master, origin: when - pos };
    nodes[0].onended = () => {
      if (live.current?.nodes === nodes) {
        stop();
        offset.current = 0;
        setPosition(0);
      }
    };
    for (const n of nodes) n.start(when, pos);
    offset.current = pos;
    setPosition(pos);
    setPlaying(true);
  };
  useEffect(() => {
    const now = ctx.current?.currentTime ?? 0;
    live.current?.gains.forEach((g, i) =>
      g.gain.setTargetAtTime(i === selected ? 1 : 0, now, 0.008),
    );
  }, [selected]);
  useEffect(() => {
    const run = live.current;
    if (run) {
      run.master.gain.setTargetAtTime(volume, ctx.current!.currentTime, 0.012);
      if (run.nodes[0].loop !== loop) {
        const t = Math.max(0, ctx.current!.currentTime - run.origin);
        if (!loop && duration) run.origin = ctx.current!.currentTime - (t % duration);
        run.nodes.forEach((n) => (n.loop = loop));
      }
    }
  }, [volume, loop, duration]);
  useEffect(() => {
    stop();
    offset.current = 0;
    setPosition(0);
    return stop;
  }, [tracks, stop]);
  useEffect(
    () => () => {
      void ctx.current?.close();
      ctx.current = null;
    },
    [],
  );
  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => {
      const run = live.current;
      if (!run || !duration) return;
      const t = Math.max(0, ctx.current!.currentTime - run.origin);
      setPosition(settings.current.loop ? t % duration : Math.min(t, duration));
    }, 40);
    return () => clearInterval(timer);
  }, [playing, duration]);
  function seek(time: number) {
    offset.current = time;
    setPosition(time);
    if (live.current) void start(time);
  }
  return { position, start, stop, playing, volume, setVolume, loop, setLoop, seek, duration };
}
