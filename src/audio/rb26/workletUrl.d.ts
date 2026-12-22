/** Vite compiles the module and gives back its URL, which is what `addModule()` wants. */
declare module '*?worker&url' {
  const url: string;
  export default url;
}
