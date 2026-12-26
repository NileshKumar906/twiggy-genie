// Original category artwork, never a representation of a catalogue item.
export function Bowl({ large = false }: { large?: boolean }) {
  return (
    <svg
      className={large ? 'feast' : 'bowl'}
      viewBox="0 0 320 256"
      aria-hidden="true"
      fill="none"
      stroke="#35271f"
      strokeWidth="5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <ellipse cx="161" cy="229" rx="112" ry="12" fill="#512813" stroke="none" opacity=".1" />
      <g fill="#ffbc32">
        <path d="M36 71q0 18 16 20-16 2-16 20-2-18-16-20 14-2 16-20Z" />
        <path d="M278 155q0 15 14 18-14 1-14 18-2-17-15-18 13-3 15-18Z" />
      </g>
      <g strokeWidth="6">
        <path d="M106 60c-21-17 20-24 4-43M142 53c-15-13 16-21 7-39" stroke="#cc4828" />
        <path d="M183 124 255 12m-50 117 80-97" strokeWidth="12" />
        <path d="M183 124 255 12m-50 117 80-97" stroke="#ffb349" />
      </g>
      <path fill="#ffefa9" d="M40 124c6-47 234-47 240 0l-10 23H51Z" />
      <path
        fill="#619656"
        d="M96 124C31 104 54 41 82 75 105 38 123 78 96 124ZM202 120c-21-50 18-73 27-39 26-27 53 32-27 39Z"
      />
      <path d="m79 85 18 35m131-28-25 26" />
      <path
        d="M87 124c-2-18 6-32 23-32-1-24 27-32 39-22 18-20 42-5 45 11 17-2 26 19 18 35l-9 17Z"
        fill="#fffdf0"
      />
      <circle cx="156" cy="100" r="20" fill="#ffbb22" />
      <path d="M61 121q12-19 24 0t24 0 24 0M191 120q12-18 24 0t24 0" stroke="#d15d1b" strokeWidth="8" />
      <path d="M116 210v14q38 14 84 0v-14" fill="#fff1d2" />
      <path fill="#f75a30" d="M41 124c3 59 48 94 119 94s116-35 119-94Z" />
      <path fill="#fff1d2" d="M41 118h238c12 0 12 17 0 17H41c-12 0-12-17 0-17Z" />
      <path d="M69 151q6 16 19 24" stroke="#ffb487" strokeWidth="7" />
      <path d="M126 158v10m67-10v10" strokeWidth="10" />
      <path d="M146 173q14 21 28 0" strokeWidth="6" />
      <path d="M105 178h15m80 0h15" stroke="#ffab83" strokeWidth="9" />
    </svg>
  );
}
export function Mark() {
  return (
    <span className="mark">
      <Bowl />
      twiggy<span>genie</span>
    </span>
  );
}
export function Plate({ kind = 0 }: { kind?: number }) {
  return (
    <svg
      className="plate"
      viewBox="0 0 116 94"
      fill="none"
      aria-hidden="true"
      stroke="#442d1f"
      strokeWidth="2.4"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <ellipse cx="56" cy="78" rx="41" ry="7" fill="#462411" opacity=".09" stroke="none" />
      {kind === 0 ? (
        <g transform="rotate(-10 55 46)">
          <ellipse cx="56" cy="53" rx="48" ry="22" fill="#fffcdf" />
          <path fill="#70a65c" d="M14 50Q29 18 100 37 87 71 14 50Z" />
          <path d="M21 49 89 39" />
          <path fill="#f6ab31" d="m28 39 53-16q9 2 9 16L35 57Q23 55 28 39" />
          <ellipse cx="31" cy="48" rx="6" ry="10" fill="#b94c21" />
          <path d="m38 43 42-13m-33 17 16-5" stroke="#ffe2a0" />
          <ellipse cx="78" cy="58" rx="12" ry="7" fill="#ed6335" />
          <ellipse cx="53" cy="62" rx="9" ry="6" fill="#ffefc5" />
        </g>
      ) : kind === 1 ? (
        <g>
          <path d="M27 53C-3 14 46 10 44 33Q52 4 68 26 100 7 83 42q25-12 13 16Z" fill="#6bab50" />
          <circle cx="40" cy="41" r="12" fill="#ef5c38" />
          <path d="m26 29 16 14m23-14-7 20" />
          <circle cx="71" cy="43" r="11" fill="#ffd144" />
          <path d="M14 48h88q-5 34-44 34T14 48" fill="#fbf0ca" />
          <path d="M24 59h68" stroke="#d74825" strokeWidth="5" />
        </g>
      ) : kind === 2 ? (
        <g>
          <path fill="#ffd052" d="M20 43Q24 22 40 29 57 6 68 29 91 20 96 45Z" />
          <path d="m33 36 7 4m11-12 3 4m12 1 6 4m7-6 4 4" stroke="#b34b23" strokeWidth="4" />
          <path d="M12 46h93l-6 11h-6q-2 23-35 23T23 57h-6Z" fill="#e16737" />
          <path d="M25 55h67m-63 9h57" stroke="#ffdd96" strokeWidth="4" />
          <path d="M57 25Q33 6 54 11l6 10q14-22 17-10Z" fill="#54844a" />
        </g>
      ) : (
        <g>
          <path fill="#f4a826" d="m32 49 57-39 13 13-33 50Z" />
          <path d="m59 41 25-22m-16 29 18-18m-9 23 14-14" stroke="#fff2c2" strokeWidth="5" />
          <path d="M12 43q38-12 70 10L64 83 22 78Z" fill="#f1633d" />
          <path d="m27 50 9 21m7-18 5 19m13-16-2 17" stroke="#ffe3a0" strokeWidth="5" />
        </g>
      )}
    </svg>
  );
}
