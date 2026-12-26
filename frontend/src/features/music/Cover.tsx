import { useId } from "react";
import type { Track } from "./music";

const palettes = {
  opening: ["#ea8961", "#ffbd72", "#ffe59c", "#ae6054", "#452f49"],
  focus: ["#24666e", "#83bbba", "#f4db99", "#387777", "#153e48"],
  close: ["#373566", "#9c7196", "#ffb67d", "#54436b", "#252039"],
  sunset: ["#4e627e", "#efa378", "#ffd27b", "#6d4b50", "#252836"],
  rain: ["#314058", "#6c9eaa", "#b9d6ce", "#346071", "#142e3d"],
  stars: ["#1e2146", "#6c6baf", "#f2b7a9", "#343867", "#161c39"],
  local: ["#313864", "#879cba", "#ffd59b", "#39445f", "#192238"],
};

export default function Cover({ track }: { track: Track }) {
  const key = "file" in track ? "local" : track.id;
  const [top, horizon, light, far, near] = palettes[key];
  const id = useId();
  return (
    <span className="music-sleeve" aria-hidden="true">
      <svg viewBox="0 0 80 80" width="72" height="72">
        <defs>
          <linearGradient id={id} x2="0" y2="1">
            <stop stopColor={top} />
            <stop offset=".41" stopColor={horizon} />
            <stop offset=".56" stopColor={light} />
            <stop offset=".59" stopColor={horizon} />
            <stop offset="1" stopColor={near} />
          </linearGradient>
        </defs>
        <path fill={`url(#${id})`} d="M0 0h80v80H0z" />
        {key === "opening" || key === "focus" || key === "close" ? (
          <>
            <circle
              cx={key === "close" ? 24 : 52}
              cy={key === "opening" ? 40 : 24}
              r={key === "close" ? 7 : 11}
              fill="#fff1bd"
            />
            <path
              d="M0 44 18 27 35 43 45 37 53 41 68 30 80 36V80H0Z"
              fill={far}
            />
            <path
              d="M0 36 24 50 41 46 48 49 80 32V80H0Z"
              fill={near}
              opacity=".58"
            />
            {key === "focus" ? (
              <>
                <path d="M0 51q12 8 25 8l17 5q13-11 38-16v32H0Z" fill={near} />
                <path
                  d="M21 21q3-1 5 2 1-4 5-4m2-5q2-1 4 2 1-3 3-3"
                  stroke={near}
                  strokeLinecap="round"
                  fill="none"
                />
                <path
                  d="M29 80Q58 69 44 65T39 55Q26 58 39 65T15 80Z"
                  fill={light}
                  opacity=".87"
                />
                <path
                  d="m9 44-6 14h4L1 67h16l-6-9h4Zm55 2-5 12h3l-5 8h14l-5-8h3ZM76 38l-8 17h4l-7 12h15V46Z"
                  fill={near}
                />
              </>
            ) : (
              <>
                <path
                  d="M0 49h8V34h8v22h6V43h11v14h8V51h6V35h7v-6h3v6h4v17h6V40h10v18h3v22H0Z"
                  fill={near}
                />
                <path
                  d="M11 40h2m-2 4h2m12 5h2m-2 5h2m3-5h1m-6 11h2m23-19h2m4 0h2m-8 5h2m4 4h2m12-4h4m-4 5h4M9 68h5m19-3h2m28-4h4"
                  stroke="#ffd68a"
                  strokeWidth="1.8"
                  opacity={key === "opening" ? 0.55 : 1}
                />
                <path
                  d="M9 13h1m23-4h1m31 13h1M41 27h1m13-14h4m-2-2v4"
                  stroke="white"
                  strokeLinecap="round"
                  opacity={key === "close" ? 0.87 : 0}
                />
              </>
            )}
          </>
        ) : (
          <>
            <circle
              cx="49"
              cy={key === "stars" ? 21 : 36}
              r={key === "stars" ? 7 : 12}
              fill="#fff3c8"
            />
            {key === "rain" ? (
              <path
                d="M5 22l3-8m6 15 2-6m4-9 4-10m1 26 4-11m5-3 2-6m3 18 3-8m6-2 2-5m7 8 3-9m5 21 1-5m5-9 4-11"
                stroke="white"
                opacity=".55"
              />
            ) : key === "stars" ? (
              <path
                d="M15 11v6m-3-3h6m49 9v4m-2-2h4M28 30h1m33-21h1M8 29h1m25-14h1m5 19h1"
                stroke="#ffedda"
                strokeLinecap="round"
              />
            ) : (
              <path
                d="M14 25q3-2 5 1 1-4 5-4M27 17q2-1 4 1 1-3 4-3"
                stroke={near}
                strokeWidth="1.2"
                strokeLinecap="round"
                fill="none"
              />
            )}
            <path
              d="M0 30l14 5 9 6 5-1 12 5 10 1 14-5 16-10v17H0Z"
              fill={far}
            />
            <path d="M0 39l13 3 9 4 12 2H0Zm80 0-13 6-10 3h23Z" fill={near} />
            <path
              d="M39 48h22m-18 2h12m-9 2h6m-10 3h15m-12 3h6m-3 4h8m-15 3h9m-4 4h5"
              stroke="#ffeab7"
              opacity=".82"
              strokeLinecap="round"
            />
            <path d="M29 48v12h-8Zm2 4 4 8h-4Z" fill="#fff3d2" />
            <path
              d="M19 61h18l-4 3H23Zm-1 5h17l-4 1zM0 62l9 3 15 9 13 6H0Zm80-3-6 3-6 11-15 7h27z"
              fill={near}
            />
          </>
        )}
      </svg>
    </span>
  );
}
