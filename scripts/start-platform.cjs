// The expanded workspace is available separately from the original studio.
process.env.STUDIO_PORT ||= '7894';
require('../studio/platform-server').start();
