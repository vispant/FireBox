// Invites on the FireBox home menus. Stays out of the way during other games,
// and when chess is open in its frame (chess shows its own).
import { startNotifier } from "./notify.js?v=1";

const menu = () => {
  const overlay = document.getElementById("overlay");
  return !!overlay && !overlay.classList.contains("hidden") && !document.querySelector('iframe[src*="chess/"], iframe[src*="ludo/"]');
};
const go = (query) => (location.href = `chess/index.html${query}`);

startNotifier({ active: menu, onAccept: (code) => go(`?ranked=${code}`), onRequests: () => go("?friends") });
