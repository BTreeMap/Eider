import type { Face } from "#kit/Animal.tsx";

// The mark in icon/mark.svg, in parts, so that Eider can close its eye.
export const eider: Face = {
    name: "Eider",
    shape: <path d="M8.99 24.92C7.1 20.93 6.57 16.94 7.73 13.37C8.99 9.49 11.83 6.86 15.08 6.86L27.68 16.94L18.65 18.2C17.39 19.98 16.76 22.29 16.97 24.92Z" />,
    eyes: [[14.14, 11.9]],
    eye: 1.21,
};
