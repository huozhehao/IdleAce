(function () {
  'use strict';

  function openUserSettings() {
    var api = window.electronAPI;
    if (!api || !api.auth) return;

    var sections = [
      {
        title: '修改用户名',
        fields: [
          { id: 'us-new-username', label: '新用户名', type: 'text', placeholder: '2-32个字符', maxlength: 32 }
        ],
        btnText: '保存用户名',
        submit: function (values, done) {
          var name = (values['us-new-username'] || '').trim();
          if (!name || name.length < 2) { window.ukToast('用户名至少2个字符', 'error'); return; }
          if (name.length > 32) { window.ukToast('用户名最多32个字符', 'error'); return; }
          api.auth.changeUsername({ newUsername: name }).then(function (r) {
            if (r.ok) {
              var el = document.getElementById('header-username');
              if (el) el.textContent = name;
              window.ukToast('用户名已更新', 'success');
              done();
            } else {
              window.ukToast(r.message || '修改失败', 'error');
            }
          }).catch(function () { window.ukToast('网络错误', 'error'); });
        }
      },
      {
        title: '修改密码',
        fields: [
          { id: 'us-old-pw', label: '原密码', type: 'password', placeholder: '输入当前密码' },
          { id: 'us-new-pw', label: '新密码', type: 'password', placeholder: '至少6位' },
          { id: 'us-new-pw2', label: '确认新密码', type: 'password', placeholder: '再次输入新密码' }
        ],
        btnText: '修改密码',
        submit: function (values, done) {
          var oldPw = values['us-old-pw'] || '';
          var newPw = values['us-new-pw'] || '';
          var newPw2 = values['us-new-pw2'] || '';
          if (!oldPw) { window.ukToast('请输入原密码', 'error'); return; }
          if (!newPw || newPw.length < 6) { window.ukToast('新密码至少6位', 'error'); return; }
          if (newPw !== newPw2) { window.ukToast('两次密码不一致', 'error'); return; }
          api.auth.changePassword({ oldPassword: oldPw, newPassword: newPw }).then(function (r) {
            if (r.ok) {
              window.ukToast('密码已修改，请牢记新密码', 'success');
              done();
            } else {
              window.ukToast(r.message || '修改失败', 'error');
            }
          }).catch(function () { window.ukToast('网络错误', 'error'); });
        }
      },
      {
        title: '绑定邮箱',
        subtitle: '用于找回密码',
        fields: [
          { id: 'us-email', label: '邮箱', type: 'email', placeholder: '请输入邮箱地址', maxlength: 128 }
        ],
        btnText: '保存邮箱',
        submit: function (values, done) {
          var email = (values['us-email'] || '').trim().toLowerCase();
          if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { window.ukToast('邮箱格式不正确', 'error'); return; }
          api.auth.changeEmail({ newEmail: email }).then(function (r) {
            if (r.ok) {
              window.ukToast(email ? '邮箱已绑定' : '邮箱已解绑', 'success');
              done();
            } else {
              window.ukToast(r.message || '保存失败', 'error');
            }
          }).catch(function () { window.ukToast('网络错误', 'error'); });
        }
      }
    ];

    var sectionIndex = 0;
    var collectedValues = {};

    function buildSection(idx) {
      var s = sections[idx];
      var fieldsHtml = s.fields.map(function (f) {
        return '<div class="us-field">'
          + '<label for="' + f.id + '">' + f.label + '</label>'
          + '<input type="' + f.type + '" id="' + f.id + '" placeholder="' + (f.placeholder || '') + '"'
          + (f.maxlength ? ' maxlength="' + f.maxlength + '"' : '') + ' />'
          + '</div>';
      }).join('');
      return ''
        + '<div class="us-section" id="us-section-' + idx + '" style="display:' + (idx === 0 ? 'block' : 'none') + '">'
        + '<h3 class="us-title">' + s.title + '</h3>'
        + (s.subtitle ? '<p class="us-subtitle">' + s.subtitle + '</p>' : '')
        + fieldsHtml
        + '<button class="us-submit-btn" id="us-submit-' + idx + '">' + s.btnText + '</button>'
        + '</div>';
    }

    var sectionsHtml = sections.map(function (_, i) { return buildSection(i); }).join('');

    var tabsHtml = sections.map(function (s, i) {
      return '<button class="us-tab' + (i === 0 ? ' active' : '') + '" data-idx="' + i + '">' + s.title + '</button>';
    }).join('');

    var contentHtml = ''
      + '<div class="us-tabs">' + tabsHtml + '</div>'
      + '<div class="us-body">' + sectionsHtml + '</div>';

    var modal = window.ukModal({
      title: '个人设置',
      width: '420px',
      contentHtml: contentHtml,
      actionsHtml: '<button id="us-close-btn" class="us-close-btn">关闭</button>',
      dismissible: true,
      onMount: function (api) {
        var root = api.root;
        var close = api.close;

        root.querySelector('#us-close-btn').addEventListener('click', close);

        // Tab switching
        var tabs = root.querySelectorAll('.us-tab');
        for (var i = 0; i < tabs.length; i++) {
          tabs[i].addEventListener('click', function () {
            var idx = parseInt(this.getAttribute('data-idx'));
            sectionIndex = idx;
            for (var j = 0; j < tabs.length; j++) {
              tabs[j].classList.toggle('active', j === idx);
              var sec = root.querySelector('#us-section-' + j);
              if (sec) sec.style.display = j === idx ? 'block' : 'none';
            }
          });
        }

        // Section submit buttons
        for (var k = 0; k < sections.length; k++) {
          (function (si) {
            var btn = root.querySelector('#us-submit-' + si);
            if (!btn) return;
            btn.addEventListener('click', function () {
              btn.disabled = true;
              btn.textContent = '请稍候...';
              var values = {};
              var fields = sections[si].fields;
              for (var fi = 0; fi < fields.length; fi++) {
                var input = root.querySelector('#' + fields[fi].id);
                if (input) values[fields[fi].id] = input.value;
              }
              sections[si].submit(values, function () {
                // done callback - reset form
                for (var fj = 0; fj < fields.length; fj++) {
                  var inp = root.querySelector('#' + fields[fj].id);
                  if (inp) inp.value = '';
                }
                btn.disabled = false;
                btn.textContent = sections[si].btnText;
              });
              btn.disabled = false;
              btn.textContent = sections[si].btnText;
            });
          })(k);
        }
      }
    });
  }

  window.openUserSettings = openUserSettings;
})();
