/** @type {import('./_venera_.js')} */
class ManWaBa extends ComicSource {
  // Note: The fields which are marked as [Optional] should be removed if not used

  // name of the source
  name = "漫蛙吧";

  // unique id of the source
  key = "manwaba";

  version = "1.1.0";

  minAppVersion = "1.4.0";

  // update url
  url = "https://cdn.jsdelivr.net/gh/venera-app/venera-configs@main/manwaba.js";

  //修改域名不能用问题
  api = "https://www.manwacs.cc/api";

  init() {
    /**
     * Sends an HTTP request.
     * @param {string} url - The URL to send the request to.
     * @param {string} method - The HTTP method (e.g., GET, POST, PUT, PATCH, DELETE).
     * @param {Object} params - The query parameters to include in the request.
     * @param {Object} headers - The headers to include in the request.
     * @param {string} payload - The payload to include in the request.
     * @returns {Promise<Object>} The response from the request.
     */
    this.fetchJson = async (
      url,
      { method = "GET", params, headers, payload }
    ) => {
      if (params) {
        let params_str = Object.keys(params)
          .map((key) => `${key}=${params[key]}`)
          .join("&");
        url += `?${params_str}`;
      }
      let res = await Network.sendRequest(method, url, headers, payload);
      if (res.status !== 200) {
        throw `Invalid status code: ${res.status}, body: ${res.body}`;
      }
      let json = JSON.parse(res.body);
      return json;
    };
    this.logger = {
      error: (msg) => {
        log("error", this.name, msg);
      },
      info: (msg) => {
        log("info", this.name, msg);
      },
      warn: (msg) => {
        log("warning", this.name, msg);
      },
    };
  }

  mapDiscoverComics(result, page, pageSize) {
    const data = result?.data;
    if (result?.code !== 200 || !Array.isArray(data?.list)) throw new Error("漫蛙未返回作品列表");
    const comics = data.list.flatMap(row => {
      const id = /^\/comic\/(\d+)$/.exec(row?.url || "")?.[1];
      const title = typeof row?.title === "string" ? row.title.trim() : "";
      if (!id || !title) return [];
      return [{
        id, title, cover: row.pic || "", author: row.author || "",
        status: row.status === 0 ? "连载" : row.status === 1 ? "完结" : null,
        tags: typeof row.tags === "string" ? row.tags.split(",").map(tag => tag.trim()).filter(Boolean) : []
      }];
    });
    return {comics, maxPage: Math.max(page, Math.ceil(Number(data.total || 0) / pageSize))};
  }

  async browse(tag, page, sort = 0) {
    const pageSize = 36;
    const response = await this.fetchJson(this.api + "/cate/", {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      payload: JSON.stringify({
        page: {page, pageSize},
        category: "comic",
        sort,
        comic: {status: -1, day: 0, tag, level: 0, areaId: 0}
      })
    });
    return this.mapDiscoverComics(response, page, pageSize);
  }

  explore = [
    {title: "最近更新", type: "multiPageComicList", load: page => this.browse("", page)}
  ];

  category = {
    title: "漫蛙漫画分类",
    parts: [{
      name: "原站题材",
      type: "dynamic",
      loader: async () => {
        const response = await Network.get("https://www.manwacs.cc/cate/", {});
        if (response.status !== 200) throw new Error("漫蛙分类 HTTP " + response.status);
        const document = new HtmlDocument(response.body);
        try {
          const genres = new Map();
          const links = document.querySelectorAll(".comic-category .ctag a[data-value], #more-tags-modal .tag-container a[data-value]");
          for (const link of links) {
            const tag = link.attributes["data-value"];
            const label = link.text.trim();
            if (label && tag === label && /^[\p{L}\p{N} -]{1,24}$/u.test(tag))
              genres.set(tag, {label, target: {page: "category", attributes: {category: label, param: tag}}});
          }
          if (!genres.size) throw new Error("漫蛙未返回原站题材");
          return Array.from(genres.values());
        } finally { document.dispose(); }
      }
    }]
  };

  categoryComics = {
    load: (_label, tag, _options, page) => {
      if (!/^[\p{L}\p{N} -]{1,24}$/u.test(tag)) throw new Error("漫蛙分类参数无效");
      return this.browse(tag, page);
    },
    ranking: {
      options: [
        "0_0-人气总榜", "0_1-人气月榜", "0_2-人气周榜", "0_3-人气日榜",
        "1_0-完结总榜", "1_1-完结月榜", "1_2-完结周榜", "1_3-完结日榜",
        "2_0-新作总榜", "2_1-新作月榜", "2_2-新作周榜", "2_3-新作日榜"
      ],
      load: async (key, page) => {
        const parts = /^([0-2])_([0-3])$/.exec(key);
        if (!parts) throw new Error("漫蛙榜单参数无效");
        const [, sort, timeType] = parts;
        const pageSize = 10;
        const response = await this.fetchJson(this.api + "/rank", {params: {page, pageSize, sort, timeType}});
        return this.mapDiscoverComics(response, page, pageSize);
      }
    }
  };

  /// search related
  search = {
    /**
     * load search result
     * @param keyword {string}
     * @param options {string[]} - options from optionList
     * @param page {number}
     * @returns {Promise<{comics: Comic[], maxPage: number}>}
     */
    load: async (keyword, options, page) => {
      const pageSize = 20;
      let url = `${this.api}/search`;
      let params = {
        keyword,
        type: "mh",
        page,
        pageSize,
      };
      let data = await this.fetchJson(url, { params }).then((res) => res.data);
      let total = data.total;
      let comics = data.list.map((item) => {
        return new Comic({
          id: item.id.toString(),
          title: item.title,
          subTitle: item.author,
          cover: item.cover,
          tags: item.tags.split(","),
          description: item.description,
          status: item.status == 0 ? "连载中" : "已完结",
        });
      });
      let maxPage = Math.ceil(total / pageSize);
      return {
        comics,
        maxPage,
      };
    },
  };

  /// single comic related
  async fetchComments(comicId, chapterId, page) {
    const pageSize = 20;
    const params = {comic_id: encodeURIComponent(comicId), page, page_size: pageSize, sort: "hot"};
    if (chapterId != null) {
      params.chapter_id = encodeURIComponent(chapterId);
      params.sort = "time";
    }
    const response = await this.fetchJson(`${this.api}/comments`, {
      params, headers: {Accept: "application/json"}
    });
    if (response.code !== 200 || !Array.isArray(response.data?.list)) {
      throw new Error("Invalid Manwaba comments response");
    }
    const mapComment = row => {
      const replies = Array.isArray(row.replies) ? row.replies.map(mapComment) : [];
      return {
        id: String(row.id), content: row.content, userName: row.user?.nickname,
        avatar: row.user?.avatar, likes: row.likes, time: row.created_at,
        replies, replyCount: replies.length
      };
    };
    const total = Number(response.data.total || 0);
    return {
      comments: response.data.list.map(mapComment),
      maxPage: Math.max(page, Math.ceil(total / pageSize)), totalCount: total
    };
  }

  comic = {
    loadComments: async (comicId, subId, page, replyTo) => this.fetchComments(comicId, null, page),
    loadChapterComments: async (comicId, epId, page, replyTo) => this.fetchComments(comicId, epId, page),
    /**
     * load comic info
     * @param id {string}
     * @returns {Promise<ComicDetails>}s
     */
    loadInfo: async (id) => {
      let url = `${this.api}/comic/${id}`;
      let data = await this.fetchJson(url, { payload: undefined }).then(
        (res) => res.data
      );
      this.logger.warn(`loadInfo: ${data}`);
      let chapterId = data.id;
      let chapterApi = `${this.api}/comic/chapter`;
      let params = {
        comicId: chapterId,
        page: 1,
        pageSize: 1,
      };
      let pageRes = await this.fetchJson(chapterApi, { params });
      let total = pageRes.pagination.total;

      let chapterRes = await this.fetchJson(chapterApi, {
        params: {
          ...params,
          pageSize: total,
        },
      });
      let chapterList = chapterRes.data;
      let chapters = new Map();
      chapterList.forEach((item) => {
        chapters.set(item.id.toString(), item.title.toString());
      });

      return new ComicDetails({
        title: data.title.toString(),
        subTitle: data.author.toString(),
        cover: data.cover,
        tags: {
          类型: data.tags.split(","),
          状态: data.status == 0 ? "连载中" : "已完结",
        },
        chapters,
        description: data.intro,
        updateTime: new Date(data.editTime * 1000).toLocaleDateString(),
      });
    },
    /**
     * load images of a chapter
     * @param comicId {string}
     * @param epId {string?}
     * @returns {Promise<{images: string[]}>}
     */
    loadEp: async (comicId, epId) => {
      let imgApi = `${this.api}/comic/image/${epId}`;
      let params = {
        page: 1,
        pageSize: 1,
        imageSource: "https://tu.mhttu.cc",
      };
      let pageNum = await this.fetchJson(imgApi, {
        params,
      }).then((res) => res.data.pagination.total);
      let imageRes = await this.fetchJson(imgApi, {
        params: {
          ...params,
          page_size: pageNum,
        },
      }).then((res) => res.data.images);
      let images = imageRes.map((item) => item.url);
      return {
        images,
      };
    },
  };
}
