import { defineConfig } from 'vitest/config'

// Test files share one test database, so run them one after another.
export default defineConfig({
    test: { 
        fileParallelism: false },
})

//export default defineConfig({
    //test: { environment: 'node', fileParallelism: false },
//})
