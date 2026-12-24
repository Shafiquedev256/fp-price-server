module.exports = { apps: [{ name: 'fp-price-server', script: 'dist/index.js', instances: 1, exec_mode: 'fork', max_memory_restart: '500M', exp_backoff_restart_delay: 1000 }] };
