const outlines = {
  mail: "M4 4.5h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2ZM2.5 6l7.5 5.2L17.5 6",
  search: "M14.3 8.5a5.8 5.8 0 1 1-11.6 0 5.8 5.8 0 0 1 11.6 0ZM12.7 12.7l4.6 4.6",
  next: "m8 5 5 5-5 5",
  back: "M17 10H3m6-6-6 6 6 6",
  plus: "M10 3.5v13M3.5 10h13",
  more: "m5.5 8 4.5 4.5L14.5 8",
};

export default function ClientIcon({ name }: { name: keyof typeof outlines }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" width="16" height="16" fill="none"
      stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round">
      <path d={outlines[name]} />
    </svg>
  );
}
