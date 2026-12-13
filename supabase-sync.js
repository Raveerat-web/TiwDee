/* supabase-sync.js — TiwDee Real Backend Adapter (Client-side anon key only) */
(function () {
  const cfg = window.TUTOR_CFG || window.TIWDEE_CFG;
  if (!cfg || !cfg.url || !cfg.anonKey || !window.supabase) return;

  const sb = window.supabase.createClient(cfg.url, cfg.anonKey);
  window.TIWDEE_SB = sb;

  const mapTutor = (r) => ({
    id: r.id,
    ownerId: r.owner_id,
    name: r.display_name,
    province: r.province,
    district: r.district || "-",
    subjects: Array.isArray(r.subjects) ? r.subjects : [],
    levels: Array.isArray(r.levels) ? r.levels : [],
    modes: Array.isArray(r.modes) ? r.modes : ["online"],
    rate: Number(r.hourly_rate || 400),
    rating: Number(r.rating || 5.0),
    reviews: Number(r.review_count || 0),
    verified: Boolean(r.verified),
    bio: r.bio || ""
  });

  const mapBooking = (b, profilesMap) => ({
    id: b.id,
    tutorId: b.tutor_id,
    learnerId: b.learner_id,
    learnerName: (profilesMap[b.learner_id] && profilesMap[b.learner_id].full_name) || "ผู้เรียน",
    subject: b.subject,
    pkg: b.package_type,
    hours: Number(b.hours || 1),
    date: b.lesson_date,
    time: b.lesson_time,
    mode: b.mode,
    price: Number(b.amount_thb || 0),
    commission: Number(b.commission_thb || 0),
    status: b.status,
    created: new Date(b.created_at).getTime(),
    reviewed: Boolean(b.reviewed)
  });

  async function syncAll() {
    try {
      const [{ data: authData }, { data: settings }, { data: tutors }, { data: reviews }] = await Promise.all([
        sb.auth.getUser(),
        sb.from("platform_settings").select("*").eq("id", 1).maybeSingle(),
        sb.from("tutors").select("*").eq("is_active", true).order("rating", { ascending: false }),
        sb.from("reviews").select("id, booking_id, tutor_id, learner_id, rating, comment, created_at").order("created_at", { ascending: false }).limit(200)
      ]);

      if (settings && typeof DB !== "undefined") {
        DB.settings.commission = Number(settings.commission_pct || 15);
      }

      if (Array.isArray(tutors) && typeof DB !== "undefined") {
        DB.tutors = tutors.map(mapTutor);
      }

      const user = authData && authData.user;
      let profilesMap = {};

      if (user) {
        const { data: myProf } = await sb.from("profiles").select("*").eq("id", user.id).maybeSingle();
        if (myProf) {
          profilesMap[myProf.id] = myProf;
          DB.users = [{ id: myProf.id, name: myProf.full_name, role: myProf.role, email: user.email }];
          DB.session = myProf.id;
        }

        const { data: bks } = await sb.from("bookings").select("*").order("created_at", { ascending: false });
        const { data: myRevs } = await sb.from("reviews").select("booking_id").eq("learner_id", user.id);
        const revSet = new Set((myRevs || []).map((x) => x.booking_id));

        if (Array.isArray(bks)) {
          DB.bookings = bks.map((b) => mapBooking({ ...b, reviewed: revSet.has(b.id) }, profilesMap));
        }
      } else if (typeof DB !== "undefined") {
        DB.users = [];
        DB.session = null;
        DB.bookings = [];
      }

      if (Array.isArray(reviews) && typeof DB !== "undefined") {
        DB.reviews = reviews.map((r) => ({
          id: r.id,
          tutorId: r.tutor_id,
          who: (profilesMap[r.learner_id] && profilesMap[r.learner_id].full_name) || "ผู้เรียนที่ยืนยันแล้ว",
          rating: Number(r.rating),
          text: r.comment
        }));
      }

      if (typeof render === "function") render();
    } catch (err) {
      console.error("[TiwDee Supabase Sync]", err);
      if (typeof toast === "function") toast("เชื่อมต่อฐานข้อมูลไม่สำเร็จ กำลังแสดงข้อมูลสำรอง");
    }
  }

  // Override key actions when connected to real Supabase
  if (typeof ACT !== "undefined") {
    ACT.sendMagicLink = async () => {
      const emailEl = document.querySelector("#authEmail");
      const nameEl = document.querySelector("#nName");
      const roleEl = document.querySelector("#nRole");
      const email = emailEl ? emailEl.value.trim() : "";
      if (!email || !email.includes("@")) {
        toast("กรุณากรอกอีเมลให้ถูกต้อง");
        return;
      }
      const { error } = await sb.auth.signInWithOtp({
        email,
        options: {
          emailRedirectTo: location.href.split("#")[0],
          data: {
            full_name: (nameEl && nameEl.value.trim()) || email.split("@")[0],
            role: (roleEl && roleEl.value) || "learner"
          }
        }
      });
      if (error) {
        toast("ส่งลิงก์ไม่สำเร็จ: " + error.message);
        return;
      }
      closeDlg();
      toast("ส่งลิงก์เข้าสู่ระบบไปที่อีเมลแล้ว กรุณาตรวจกล่องจดหมาย");
    };

    ACT.logout = async () => {
      await sb.auth.signOut();
      DB.session = null;
      DB.users = [];
      closeDlg();
      location.hash = "#/";
      render();
      toast("ออกจากระบบแล้ว");
    };

    ACT.book = (el) =>
      requireRole("learner", async () => {
        const tutorId = el.dataset.id;
        const pkgId = (document.querySelector("input[name=pkg]:checked") || {}).value || "single";
        const subject = document.querySelector("#bSubj").value;
        const lessonDate = document.querySelector("#bDate").value;
        const lessonTime = document.querySelector("#bTime").value;
        const mode = document.querySelector("#bMode").value;

        const { data, error } = await sb.rpc("create_booking", {
          p_tutor_id: tutorId,
          p_subject: subject,
          p_package_type: pkgId,
          p_lesson_date: lessonDate,
          p_lesson_time: lessonTime,
          p_mode: mode
        });

        if (error) {
          const mapErr = {
            TRIAL_ALREADY_USED: "คุณใช้สิทธิ์ทดลองเรียนกับติวเตอร์ท่านนี้ไปแล้ว",
            INVALID_DATE: "กรุณาเลือกวันที่เรียนล่วงหน้า",
            INVALID_SUBJECT_OR_MODE: "วิชาหรือรูปแบบการเรียนไม่ถูกต้อง"
          };
          toast(mapErr[error.message] || ("จองไม่สำเร็จ: " + error.message));
          return;
        }
        await syncAll();
        location.hash = "#/pay/" + data.id;
      });

    ACT.cancel = async (el) => {
      const { error } = await sb.from("bookings").update({ status: "cancelled" }).eq("id", el.dataset.id);
      if (error) { toast("ยกเลิกไม่สำเร็จ"); return; }
      await syncAll();
      if (location.hash.startsWith("#/pay")) location.hash = "#/mine";
      toast("ยกเลิกรายการจองแล้ว");
    };

    ACT.tdone = async (el) => {
      const { error } = await sb.from("bookings").update({ status: "done_pending" }).eq("id", el.dataset.id);
      if (error) { toast("อัปเดตสถานะไม่สำเร็จ"); return; }
      await syncAll();
      toast("แจ้งสอนเสร็จแล้ว รอผู้เรียนยืนยัน");
    };

    ACT.confirm = async (el) => {
      const { error } = await sb
        .from("bookings")
        .update({ status: "completed", completed_at: new Date().toISOString() })
        .eq("id", el.dataset.id);
      if (error) { toast("ยืนยันไม่สำเร็จ"); return; }
      await syncAll();
      toast("ยืนยันเรียนเสร็จแล้ว ระบบกำลังดำเนินการปล่อยเงิน");
    };

    ACT.sendReview = async (el) => {
      const b = bookingById(el.dataset.id);
      const u = me();
      if (!b || !u) return;
      const rating = +document.querySelector("#rStar").value;
      const comment = document.querySelector("#rText").value.trim();
      const { error } = await sb.from("reviews").insert({
        booking_id: b.id,
        tutor_id: b.tutorId,
        learner_id: u.id,
        rating,
        comment
      });
      if (error) {
        toast("ส่งรีวิวไม่สำเร็จ: " + error.message);
        return;
      }
      closeDlg();
      await syncAll();
      toast("ขอบคุณสำหรับรีวิว");
    };

    ACT.saveProfile = async () => {
      const u = me();
      if (!u) return;
      const subs = document.querySelector("#pSubj").value.split(",").map((s) => s.trim()).filter(Boolean);
      const modes = [...document.querySelectorAll("#pModes input:checked")].map((x) => x.value);
      const levels = [...document.querySelectorAll("#pLevels input:checked")].map((x) => x.value);
      const displayName = document.querySelector("#pName").value.trim();
      if (!displayName || !subs.length || !modes.length) {
        toast("กรุณากรอกชื่อ วิชา และเลือกรูปแบบการสอนอย่างน้อย 1 อย่าง");
        return;
      }
      const payload = {
        owner_id: u.id,
        display_name: displayName,
        province: document.querySelector("#pProv").value,
        district: document.querySelector("#pDist").value.trim() || "-",
        subjects: subs,
        levels: levels.length ? levels : ["ผู้ใหญ่/ทั่วไป"],
        modes,
        hourly_rate: Math.max(100, +document.querySelector("#pRate").value || 400),
        bio: document.querySelector("#pBio").value.trim()
      };
      const { error } = await sb.from("tutors").upsert(payload, { onConflict: "owner_id" });
      if (error) {
        toast("บันทึกโปรไฟล์ไม่สำเร็จ: " + error.message);
        return;
      }
      await syncAll();
      toast("บันทึกโปรไฟล์ลงฐานข้อมูลแล้ว");
    };

    ACT.saveFee = async () => {
      const v = Math.min(50, Math.max(0, +document.querySelector("#cm").value || 0));
      const { error } = await sb.from("platform_settings").update({ commission_pct: v, updated_at: new Date().toISOString() }).eq("id", 1);
      if (error) { toast("บันทึกไม่สำเร็จ"); return; }
      await syncAll();
      toast(`ตั้งค่าคอมมิชชัน ${v}% แล้ว`);
    };

    ACT.verify = async (el) => {
      const { error } = await sb.from("tutors").update({ verified: true }).eq("id", el.dataset.id);
      if (error) { toast("ยืนยันไม่สำเร็จ"); return; }
      await syncAll();
      toast("ยืนยันตัวตนติวเตอร์แล้ว");
    };
  }

  sb.auth.onAuthStateChange(() => { syncAll(); });
  syncAll();
})();
