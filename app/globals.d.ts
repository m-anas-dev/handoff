declare module "*.css";

// App Bridge's navigation element has no type in this template yet.
declare namespace React.JSX {
  interface IntrinsicElements {
    "s-app-nav": { children?: React.ReactNode };
  }
}
