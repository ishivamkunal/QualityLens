// Isolated engine-only server, kept for debugging the original studio alone.
process.env.STUDIO_PORT ||= "7893";
process.argv[2] = "engine";
require("../cli");
