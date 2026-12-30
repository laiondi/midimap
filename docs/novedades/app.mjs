// Conserva los enlaces del Feed, incluidos los perfiles compartidos.
const target = new URL('../conecta/', location.href);
target.search = location.search;
document.getElementById('red-link').href = target.href;
location.replace(target.href);
