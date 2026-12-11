import React from "react";

export default function SkeletonRows({ rows = 5, columns = 6 }) {
  return (
    <div className="skeleton-table" aria-busy="true" aria-label="Loading records">
      {Array.from({ length: rows }).map((_, rowIdx) => (
        <div key={rowIdx} className="skeleton-row">
          {Array.from({ length: columns }).map((__, colIdx) => (
            <div
              key={colIdx}
              className={`skeleton-line ${colIdx === 0 ? "wide" : ""}`}
            />
          ))}
        </div>
      ))}
    </div>
  );
}
