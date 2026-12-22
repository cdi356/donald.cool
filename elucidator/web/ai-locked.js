"use strict";
const params = new URLSearchParams(location.search);
const why = document.getElementById("why");
if (params.has("bad")) why.textContent = "that invite has ended or isn't right. ask donald for a new one.";
if (params.has("wait")) why.textContent = "too many tries. wait 15 minutes.";
startClock();
