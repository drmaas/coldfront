interface IconProps {
  name: string;
}

import { windVaneRotationDegrees } from "../lib/domain";

export function WindVane({ directionFromDegrees }: { directionFromDegrees: number }) {
  const rotation = windVaneRotationDegrees(directionFromDegrees);
  return (
    <svg className="wind-vane" viewBox="0 0 16 16" aria-hidden="true">
      <g transform={`rotate(${rotation} 8 8)`}>
        <path
          d="M8 2 L8 13 M8 13 L5.5 10 M8 13 L10.5 10"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
        />
      </g>
    </svg>
  );
}

export function PrecipDrop({ conditionIcon = "" }: { conditionIcon?: string }) {
  const snowy = conditionIcon.includes("snow");
  const sleety = conditionIcon.includes("freezing");
  return (
    <svg className="precip-drop" viewBox="0 0 12 16" aria-hidden="true">
      {snowy ? (
        <path
          d="M6 2v12 M1.5 4.5l9 7 M10.5 4.5l-9 7 M4 2.8l1.2 2 M8 2.8l-1.2 2 M4 13.2l1.2-2 M8 13.2l-1.2-2"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinecap="round"
          fill="none"
        />
      ) : sleety ? (
        <>
          <path
            d="M3.5 4.5c1.7 2 3 3.5 3 5.5a3 3 0 1 1-6 0c0-2 1.3-3.5 3-5.5z"
            fill="currentColor"
          />
          <path
            d="M9 5.5v7 M6.8 7.2l4.4 3.6 M11.2 7.2l-4.4 3.6"
            stroke="currentColor"
            strokeWidth="1.1"
            strokeLinecap="round"
            fill="none"
          />
        </>
      ) : (
        <path
          d="M6 1.5c2.8 3.4 5 5.8 5 9a5 5 0 1 1-10 0c0-3.2 2.2-5.6 5-9z"
          fill="currentColor"
        />
      )}
    </svg>
  );
}

export function WeatherIcon({ name }: IconProps) {
  const sleety = name.includes("freezing");
  const rainy =
    !sleety && (name.includes("rain") || name === "drizzle");
  const snowy = name.includes("snow");
  const storm = name === "thunder";
  const night = name.endsWith("-night");
  const cloudy =
    name === "overcast" ||
    name === "fog" ||
    name === "partly-cloudy" ||
    name === "partly-cloudy-night" ||
    rainy ||
    sleety ||
    snowy ||
    storm;
  const sun = name === "clear" || name === "mainly-clear" || name === "partly-cloudy";
  const moon =
    name === "clear-night" || name === "mainly-clear-night" || name === "partly-cloudy-night";
  return (
    <svg className="weather-icon" viewBox="0 0 32 32" aria-hidden="true">
      {sun && <circle cx={cloudy ? 11 : 16} cy={cloudy ? 12 : 16} r={6} fill="#f5b942" />}
      {sun && !cloudy && (
        <g stroke="#f5b942" strokeWidth="1.6" strokeLinecap="round">
          <path d="M16 4 v3 M16 25 v3 M4 16 h3 M25 16 h3 M7.5 7.5 l2 2 M22.5 22.5 l2 2 M24.5 7.5 l-2 2 M9.5 22.5 l-2 2" />
        </g>
      )}
      {moon && (
        <path
          d={
            cloudy
              ? "M14 7.5A5.5 5.5 0 1 0 14 18.5 4.5 4.5 0 1 1 14 7.5z"
              : "M20 8A7.5 7.5 0 1 0 20 23 6 6 0 1 1 20 8z"
          }
          fill="#cfd8e6"
        />
      )}
      {cloudy && (
        <path
          d="M10 22h13a5 5 0 0 0 .4-10 6.5 6.5 0 0 0-12.4-1.2A4.5 4.5 0 0 0 10 22z"
          fill={name === "fog" ? "#c5ccd4" : night ? "#7a8ea3" : "#8aa0b8"}
        />
      )}
      {rainy && (
        <path
          d="M12 24 l-1.4 3 M17 24 l-1.4 3 M22 24 l-1.4 3"
          stroke="#5b8def"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
      )}
      {sleety && (
        <>
          <path
            d="M13 24 l-1.4 3"
            stroke="#5b8def"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
          <path
            d="M20 24 v3 M18.8 25.2 h2.4"
            stroke="var(--snow-mark)"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
        </>
      )}
      {snowy && (
        <path
          d="M13 24 v3 M17.5 24 v3 M22 24 v3 M11.8 25.2 h2.4 M16.3 25.2 h2.4 M20.8 25.2 h2.4"
          stroke="var(--snow-mark)"
          strokeWidth="1.2"
          strokeLinecap="round"
        />
      )}
      {storm && <path d="M15 22 l-2 4 h3 l-2 4" fill="#f5b942" />}
    </svg>
  );
}

export function ColdFront({ className = "front" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 72 16" aria-hidden="true">
      <path d="M0 5 H72" stroke="var(--accent)" strokeWidth="1.5" />
      <path d="M6 5 L12 14 L18 5 Z" fill="var(--accent)" />
      <path d="M24 5 L30 14 L36 5 Z" fill="var(--accent)" />
      <path d="M42 5 L48 14 L54 5 Z" fill="var(--accent)" />
      <path d="M60 5 L66 14 L72 5 Z" fill="var(--accent)" />
    </svg>
  );
}

export function Wordmark() {
  return (
    <div className="wordmark">
      <span>Coldfront</span>
      <ColdFront />
    </div>
  );
}
