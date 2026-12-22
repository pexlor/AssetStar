package httpapi

import "testing"

// TestFreedomPlan 验证试算默认值、幂等写入、版本冲突和错误参数。
func TestFreedomPlan(t *testing.T) {
	_, h, c := apiFixture(t)
	const path = "/api/freedom"
	const body = `{"monthly":800000,"essential":400000,"rate":350,"invest":["stock"],"liquid":[],"version":0}`
	for _, x := range []struct {
		method, key, payload string
		status               int
		version              float64
	}{
		{"GET", "", "", 200, 0}, {"PUT", "one", body, 200, 1}, {"PUT", "one", body, 200, 1}, {"PUT", "two", body, 409, 0}, {"PUT", "bad", `{"version":1,"monthly":100,"essential":101,"rate":400,"invest":[],"liquid":[]}`, 400, 0}, {"PUT", "bad-scope", `{"version":1,"monthly":100,"essential":100,"rate":400,"invest":["liability"],"liquid":[]}`, 400, 0}, {"GET", "", "", 200, 1},
	} {
		status, v := requestAPI(t, h, c, "", x.method, path, x.payload, x.key)
		if status != x.status || status == 200 && (v["version"] != x.version || x.version == 1 && v["rate"] != float64(350)) {
			t.Fatalf("%v %d %v", x, status, v)
		}
	}
}
