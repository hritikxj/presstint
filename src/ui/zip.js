// Converted files are already compressed. Store them without another compression pass.
self.onmessage = ({data}) => {
  try {
    const archive = fflate.zipSync(Object.fromEntries(data), {level:0});
    self.postMessage(archive,[archive.buffer]);
  } catch { self.postMessage(null); }
};
