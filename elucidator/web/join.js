"use strict";
const params = new URLSearchParams(location.search);
const why = document.getElementById("why");
if (params.has("bad")) why.textContent = "that code didn't work. check it, or ask donald for a new one.";
if (params.has("wait")) why.textContent = "too many tries. wait 15 minutes.";
startClock();
